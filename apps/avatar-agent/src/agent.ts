/**
 * Звʼязок із сервером: агент сам підключається (ноут за NAT закладу, портів відкривати не треба).
 * WS лише отримує репліки; запис гостя і відповідь — HTTP з тим самим токеном.
 * Розмова — історія на сесію гостя, забувається, коли сесія закінчилась.
 */
import type { AvatarAgentEvent, AvatarAgentMsg } from "@deye/shared/avatar";
import type { AgentConfig } from "./config.ts";
import type { ChatMessage, Providers } from "./providers.ts";
import { systemPrompt } from "./prompt.ts";
import type { Play } from "./player.ts";

/** Скільки реплік (гість + аватар) памʼятати в сесії. */
const HISTORY = 12;
/** Історія без активності забувається і без session_end (агент міг пропустити його під час обриву). */
const HISTORY_TTL_MS = 20 * 60_000;

export interface Log { info(msg: string, extra?: unknown): void; warn(msg: string, extra?: unknown): void }

export class AvatarAgent {
  private history = new Map<string, { msgs: ChatMessage[]; at: number }>();
  private ws: WebSocket | null = null;
  private stopped = false;
  private backoff = 1000;
  private cfg: AgentConfig;
  private p: Providers;
  private log: Log;
  private f: typeof fetch;
  private play: Play | null;

  /** play — стрім-режим: відповідь звучить локально (у віртуальний вихід, який захоплює OBS / слухає UE). */
  constructor(cfg: AgentConfig, p: Providers, log: Log, f: typeof fetch = fetch, play: Play | null = null) {
    this.cfg = cfg; this.p = p; this.log = log; this.f = f; this.play = play;
  }

  start() {
    this.stopped = false;
    this.connect();
  }
  stop() { this.stopped = true; this.ws?.close(); }

  private connect() {
    if (this.stopped) return;
    const url = `${this.cfg.serverUrl.replace(/^http/, "ws")}/ws/avatar/agent?token=${encodeURIComponent(this.cfg.agentToken)}`;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => { this.log.info("підключено до сервера"); };
    ws.onmessage = (ev) => {
      let msg: AvatarAgentMsg;
      try { msg = JSON.parse(String(ev.data)) as AvatarAgentMsg; } catch { return; }
      if (msg.type === "hello") { this.backoff = 1000; this.log.info(`агент організації ${msg.orgId} на звʼязку`); return; }
      if (msg.type === "session_end") { this.history.delete(msg.sessionId); return; }
      if (msg.type === "utterance") void this.handle(msg);
    };
    ws.onclose = (ev) => {
      if (this.stopped) return;
      if (ev.code === 1008) this.log.warn(`сервер відхилив підключення: ${ev.reason || "токен"} — перевірте AGENT_TOKEN`);
      const wait = this.backoff;
      this.backoff = Math.min(this.backoff * 2, 30_000);
      this.log.warn(`звʼязок втрачено, повтор через ${Math.round(wait / 1000)} с`);
      setTimeout(() => this.connect(), wait);
    };
    ws.onerror = () => { /* за ним завжди йде close */ };
  }

  private async api(path: string, init: RequestInit = {}) {
    const r = await this.f(`${this.cfg.serverUrl}${path}`, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${this.cfg.agentToken}` }, signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
    return r;
  }
  private event(id: string, ev: AvatarAgentEvent) {
    return this.api(`/api/avatar/agent/utterances/${id}/event`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(ev) });
  }

  /** Одна репліка гостя: аудіо -> текст -> відповідь -> голос. Повертає час етапів для логу. */
  async handle(u: Extract<AvatarAgentMsg, { type: "utterance" }>) {
    const t0 = Date.now();
    try {
      const audio = Buffer.from(await (await this.api(`/api/avatar/agent/utterances/${u.id}/audio`)).arrayBuffer());
      const heard = await this.p.transcribe(audio, u.mime);
      const t1 = Date.now();
      await this.event(u.id, { kind: "transcript", text: heard });

      this.pruneHistory();
      const h = this.history.get(u.sessionId) ?? { msgs: [], at: 0 };
      const messages: ChatMessage[] = [
        { role: "system", content: systemPrompt(u.venue, { avatarName: this.cfg.avatarName, persona: this.cfg.persona }) },
        ...h.msgs,
        { role: "user", content: heard || "(гість щось сказав, але розпізнати не вдалося)" },
      ];
      const answer = (await this.p.chat(messages)) || "Вибачте, я не зовсім зрозуміла. Повторіть, будь ласка.";
      const t2 = Date.now();
      h.msgs.push({ role: "user", content: heard }, { role: "assistant", content: answer });
      h.msgs.splice(0, Math.max(0, h.msgs.length - HISTORY));
      h.at = Date.now();
      this.history.set(u.sessionId, h);

      const mp3 = await this.p.speak(answer);
      const t3 = Date.now();
      // файл їде на сервер і в стрім-режимі: якщо стрім упав, ТБ програє його сам
      await this.event(u.id, { kind: "reply", text: answer, audio: mp3 ? mp3.toString("base64") : null });
      if (mp3 && this.play) void this.play(mp3).catch((e: Error) => this.log.warn(`локальне відтворення: ${e.message}`));
      this.log.info(`«${heard}» -> «${answer}»`, { stt: t1 - t0, llm: t2 - t1, tts: t3 - t2, total: Date.now() - t0 });
      return { stt: t1 - t0, llm: t2 - t1, tts: t3 - t2 };
    } catch (e) {
      this.log.warn(`репліка ${u.id} не вдалась: ${(e as Error).message}`);
      await this.event(u.id, { kind: "error", message: (e as Error).message.slice(0, 400) }).catch(() => {});
      return null;
    }
  }

  private pruneHistory() {
    const now = Date.now();
    for (const [k, v] of this.history) if (now - v.at > HISTORY_TTL_MS) this.history.delete(k);
  }
}
