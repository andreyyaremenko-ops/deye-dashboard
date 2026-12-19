/**
 * Квитки QR і розмови асистента — у памʼяті процесу API (він один). Одна розмова на екран і асистента.
 * Рестарт API розмову «забуває»: агент на наступному запиті отримає 404 і закриє кімнату сам.
 */
import { ASSISTANT_QR_ROTATE_S, ASSISTANT_TICKET_TTL_S } from "@deye/shared/assistant";
import { randomToken } from "../lib/crypto.ts";

interface Place { screenId: string; assistantId: string; orgId: string }
export interface Ticket extends Place { ticket: string; issuedAt: number }
export interface Talk extends Place { sid: string; rowId: string; startedAt: number; maxS: number; staffCalls: number; show: string[] }
const at = (p: { screenId: string; assistantId: string }) => `${p.screenId}:${p.assistantId}`;

export class AssistantHub {
  private tickets = new Map<string, Ticket>();
  private current = new Map<string, string>();     // місце -> квиток на QR
  private talks = new Map<string, Talk>();
  private byPlace = new Map<string, string>();     // місце -> sid ("" — місце зайнято, розмова саме створюється)
  private ended = new Map<string, { rowId: string; at: number }>();   // щойно завершені: агент ще дошле токени
  private timer: ReturnType<typeof setInterval>;
  private readonly now: () => number;
  private readonly onExpire: (t: Talk) => void;

  constructor(o: { now?: () => number; onExpire: (t: Talk) => void }) {
    this.now = o.now ?? Date.now; this.onExpire = o.onExpire;
    this.timer = setInterval(() => this.sweep(), 5_000); this.timer.unref?.();
  }

  ticketFor(p: Place): Ticket {
    const cur = this.tickets.get(this.current.get(at(p)) ?? "");
    if (cur && this.now() - cur.issuedAt < ASSISTANT_QR_ROTATE_S * 1000) return cur;
    const t: Ticket = { ...p, ticket: randomToken(12), issuedAt: this.now() };
    this.tickets.set(t.ticket, t); this.current.set(at(p), t.ticket);
    return t;
  }
  peek(ticket: string): Ticket | null {
    const t = this.tickets.get(ticket);
    return t && this.now() - t.issuedAt < ASSISTANT_TICKET_TTL_S * 1000 ? t : null;
  }
  /** Займає місце до першого await, щоб двоє гостей із тим самим QR не почали дві розмови. */
  reserve(t: Ticket): boolean {
    if (this.byPlace.has(at(t))) return false;
    this.byPlace.set(at(t), ""); this.tickets.delete(t.ticket); this.current.delete(at(t));
    return true;
  }
  release(p: Place) { if (this.byPlace.get(at(p)) === "") this.byPlace.delete(at(p)); }
  start(p: Place, rowId: string, maxS: number): Talk {
    const talk: Talk = { screenId: p.screenId, assistantId: p.assistantId, orgId: p.orgId, sid: `as-${randomToken(15)}`, rowId, startedAt: this.now(), maxS, staffCalls: 0, show: [] };
    this.talks.set(talk.sid, talk); this.byPlace.set(at(p), talk.sid);
    return talk;
  }
  talk(sid: string) { return this.talks.get(sid) ?? null; }
  /** Рядок розмови для обліку: і під час неї, і хвилину після. */
  rowOf(sid: string) { return this.talks.get(sid)?.rowId ?? this.ended.get(sid)?.rowId ?? null; }
  active(p: { screenId: string; assistantId: string }) { return this.talks.get(this.byPlace.get(at(p)) ?? "") ?? null; }
  end(sid: string): Talk | null {
    const t = this.talks.get(sid);
    if (!t) return null;
    this.talks.delete(sid); this.ended.set(sid, { rowId: t.rowId, at: this.now() });
    if (this.byPlace.get(at(t)) === sid) this.byPlace.delete(at(t));
    return t;
  }
  /** Запас 15 с: зазвичай агент прощається й закриває розмову сам, це на випадок, якщо він зник. */
  sweep() {
    for (const [k, e] of this.ended) if (this.now() - e.at > 60_000) this.ended.delete(k);
    for (const [k, t] of this.tickets) if (!this.peek(k)) { this.tickets.delete(k); if (this.current.get(at(t)) === k) this.current.delete(at(t)); }
    for (const t of [...this.talks.values()]) if (this.now() - t.startedAt > (t.maxS + 15) * 1000) this.onExpire(t);
  }
  close() { clearInterval(this.timer); }
}
