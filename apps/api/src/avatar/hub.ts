/**
 * Розмовний аватар: стан у памʼяті процесу API (він один). Агенти на ноутах закладів, QR-квитки, сесії гостей,
 * репліки, що чекають відповіді агента. Рестарт API все це скидає — ТБ за хвилину отримає новий квиток,
 * агент перепідключиться, гість побачить «сесія закінчилась» і відсканує ще раз.
 */
import { randomToken } from "../lib/crypto.ts";
import {
  AVATAR_QR_ROTATE_S, AVATAR_REPLY_TIMEOUT_S, AVATAR_SESSION_IDLE_S, AVATAR_SESSION_MAX_S, AVATAR_TICKET_TTL_S,
  type AvatarAgentMsg, type AvatarVenue,
} from "@deye/shared/avatar";

export interface AgentConn { connId: string; send: (m: AvatarAgentMsg) => void; since: number }
interface Ticket { ticket: string; screenId: string; orgId: string; issuedAt: number; expiresAt: number }
export interface Session { id: string; screenId: string; orgId: string; startedAt: number; lastAt: number; pending: string | null }
export interface Reply { transcript: string; text: string; url: string | null }
interface Utterance {
  id: string; sessionId: string; screenId: string; orgId: string; mime: string; audio: Buffer; transcript: string;
  resolve: (r: Reply) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout>;
}

export class AvatarError extends Error {
  code: "offline" | "busy" | "expired" | "no_session" | "pending" | "timeout" | "agent";
  constructor(code: AvatarError["code"], message: string) { super(message); this.code = code; }
}

export class AvatarHub {
  private agents = new Map<string, AgentConn>();          // orgId -> останнє підключення агента
  private tickets = new Map<string, Ticket>();            // квиток -> екран
  private screenTicket = new Map<string, string>();       // screenId -> поточний квиток на QR
  private sessions = new Map<string, Session>();
  private screenSession = new Map<string, string>();      // screenId -> активна сесія
  private utterances = new Map<string, Utterance>();
  private sweeper: ReturnType<typeof setInterval>;

  private opts: { now?: () => number; onSessionEnd?: (s: Session) => void };
  constructor(opts: { now?: () => number; onSessionEnd?: (s: Session) => void } = {}) {
    this.opts = opts;
    this.sweeper = setInterval(() => this.sweep(), 10_000);
    this.sweeper.unref?.();
  }
  private now() { return this.opts.now?.() ?? Date.now(); }

  // --- агенти ---

  /** Нове підключення агента організації витісняє старе: на ноуті перезапустили агента. Повертає функцію відʼєднання. */
  attachAgent(orgId: string, conn: AgentConn): () => void {
    this.agents.set(orgId, conn);
    return () => {
      if (this.agents.get(orgId)?.connId !== conn.connId) return;
      this.agents.delete(orgId);
      // репліки, що чекали саме цього агента, далі не дочекаються
      for (const u of [...this.utterances.values()]) if (u.orgId === orgId) this.failUtterance(u.id, new AvatarError("agent", "Аватар відключився"));
    };
  }
  online(orgId: string) { return this.agents.has(orgId); }

  // --- квитки для QR ---

  /** Поточний квиток екрана; новий — раз на AVATAR_QR_ROTATE_S. Попередній ще живе до свого expiresAt. */
  ticketFor(screenId: string, orgId: string): Ticket {
    const now = this.now();
    const cur = this.tickets.get(this.screenTicket.get(screenId) ?? "");
    if (cur && now - cur.issuedAt < AVATAR_QR_ROTATE_S * 1000) return cur;
    const t: Ticket = { ticket: randomToken(12), screenId, orgId, issuedAt: now, expiresAt: now + AVATAR_TICKET_TTL_S * 1000 };
    this.tickets.set(t.ticket, t);
    this.screenTicket.set(screenId, t.ticket);
    return t;
  }

  /** Гість відсканував QR. Одна розмова на екран: поки інший гість говорить — busy. */
  join(ticket: string): Session {
    const t = this.tickets.get(ticket);
    if (!t || t.expiresAt < this.now()) throw new AvatarError("expired", "QR-код застарів — відскануйте новий з екрана");
    if (!this.online(t.orgId)) throw new AvatarError("offline", "Аватар зараз недоступний");
    const active = this.activeSession(t.screenId);
    if (active) throw new AvatarError("busy", "Зараз з аватаром розмовляє інший гість. Спробуйте за хвилину");
    const now = this.now();
    const s: Session = { id: randomToken(18), screenId: t.screenId, orgId: t.orgId, startedAt: now, lastAt: now, pending: null };
    this.sessions.set(s.id, s);
    this.screenSession.set(t.screenId, s.id);
    // квиток використано: QR на екрані зміниться при наступному запиті ТБ
    this.tickets.delete(ticket);
    if (this.screenTicket.get(t.screenId) === ticket) this.screenTicket.delete(t.screenId);
    return s;
  }

  session(id: string): Session {
    const s = this.sessions.get(id);
    if (!s || this.expired(s)) { if (s) this.endSession(s.id); throw new AvatarError("no_session", "Сесія закінчилась — відскануйте QR ще раз"); }
    return s;
  }
  touch(id: string) { const s = this.session(id); s.lastAt = this.now(); return s; }

  activeSession(screenId: string): Session | null {
    const id = this.screenSession.get(screenId);
    const s = id ? this.sessions.get(id) : undefined;
    if (!s) return null;
    if (this.expired(s)) { this.endSession(s.id); return null; }
    return s;
  }

  endSession(id: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    this.sessions.delete(id);
    if (this.screenSession.get(s.screenId) === id) this.screenSession.delete(s.screenId);
    if (s.pending) this.failUtterance(s.pending, new AvatarError("no_session", "Сесія закінчилась"));
    this.agents.get(s.orgId)?.send({ type: "session_end", sessionId: id });
    this.opts.onSessionEnd?.(s);
  }

  private expired(s: Session) {
    const now = this.now();
    // поки агент думає над реплікою, сесія не гасне через тишу
    return now - s.startedAt > AVATAR_SESSION_MAX_S * 1000 || (!s.pending && now - s.lastAt > AVATAR_SESSION_IDLE_S * 1000);
  }

  // --- репліки ---

  /** Репліка гостя -> агенту. Проміс віддає відповідь, коли агент її надішле (або помилку за таймаутом). */
  speak(sessionId: string, audio: Buffer, mime: string, venue: AvatarVenue): { id: string; reply: Promise<Reply> } {
    const s = this.touch(sessionId);
    if (s.pending) throw new AvatarError("pending", "Аватар ще відповідає на попереднє питання");
    const agent = this.agents.get(s.orgId);
    if (!agent) throw new AvatarError("offline", "Аватар зараз недоступний");
    const id = randomToken(12);
    let resolve!: (r: Reply) => void, reject!: (e: Error) => void;
    const reply = new Promise<Reply>((ok, fail) => { resolve = ok; reject = fail; });
    const timer = setTimeout(() => this.failUtterance(id, new AvatarError("timeout", "Аватар не встиг відповісти")), AVATAR_REPLY_TIMEOUT_S * 1000);
    timer.unref?.();
    this.utterances.set(id, { id, sessionId, screenId: s.screenId, orgId: s.orgId, mime, audio, transcript: "", resolve, reject, timer });
    s.pending = id;
    agent.send({ type: "utterance", id, sessionId, screenId: s.screenId, mime, venue });
    return { id, reply };
  }

  /** Репліка для агента цієї організації (чужий токен не бачить чужих реплік). */
  utterance(id: string, orgId: string) {
    const u = this.utterances.get(id);
    return u && u.orgId === orgId ? u : null;
  }
  setTranscript(id: string, text: string) { const u = this.utterances.get(id); if (u) u.transcript = text; }

  resolveUtterance(id: string, r: Omit<Reply, "transcript">) {
    const u = this.utterances.get(id);
    if (!u) return;
    this.finish(u);
    u.resolve({ transcript: u.transcript, ...r });
  }
  failUtterance(id: string, e: Error) {
    const u = this.utterances.get(id);
    if (!u) return;
    this.finish(u);
    u.reject(e);
  }
  private finish(u: Utterance) {
    clearTimeout(u.timer);
    this.utterances.delete(u.id);
    const s = this.sessions.get(u.sessionId);
    if (s && s.pending === u.id) { s.pending = null; s.lastAt = this.now(); }
  }

  /** Прибирання застарілих квитків і сесій (виклик таймером; тести кличуть напряму). */
  sweep() {
    const now = this.now();
    for (const [k, t] of this.tickets) if (t.expiresAt < now) { this.tickets.delete(k); if (this.screenTicket.get(t.screenId) === k) this.screenTicket.delete(t.screenId); }
    for (const s of [...this.sessions.values()]) if (this.expired(s)) this.endSession(s.id);
  }

  close() {
    clearInterval(this.sweeper);
    for (const u of [...this.utterances.values()]) this.failUtterance(u.id, new AvatarError("agent", "Сервер зупиняється"));
  }
}
