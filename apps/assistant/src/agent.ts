/**
 * Агент голосового асистента (LiveKit Agents). Один процес-воркер на сервері, на кожну розмову — свій підпроцес.
 * Нічого про заклад не знає сам: промпт, ключ моделі й список тулів бере в API за id розмови (= назва кімнати),
 * тули теж виконує API. Тому ключі не потрапляють ні в кімнату, ні в середовище агента.
 */
import { fileURLToPath } from "node:url";
import { type JobContext, ServerOptions, cli, defineAgent, llm, voice } from "@livekit/agents";
import { RoomEvent } from "@livekit/rtc-node";
import * as openai from "@livekit/agents-plugin-openai";
import * as xai from "@livekit/agents-plugin-xai";
import { ASSISTANT_AGENT, ASSISTANT_GUEST, ASSISTANT_INTERRUPT_TOPIC, type AssistantAgentConfig } from "@deye/shared/assistant";

const API = process.env.API_INTERNAL_URL ?? "http://api:3000";
/** Гість мовчить стільки секунд — перепитуємо, ще стільки ж — закінчуємо. */
const AWAY_S = 30;
const BYE_MS = 8_000;

async function call<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST", signal: AbortSignal.timeout(12_000),
    headers: { authorization: `Bearer ${process.env.LIVEKIT_API_SECRET}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`API ${path.split("/").at(-1)}: ${r.status}`);
  return await r.json() as T;
}

function model(c: AssistantAgentConfig) {
  if (c.provider === "xai") return new xai.realtime.RealtimeModel({ apiKey: c.apiKey, model: c.model, voice: c.voice });
  return new openai.realtime.RealtimeModel({ apiKey: c.apiKey, model: c.model, voice: c.voice });
}

const EV = voice.AgentSessionEventTypes;

export default defineAgent({
  entry: async (ctx: JobContext) => {
    const sid = String((JSON.parse(ctx.job.metadata || "{}") as { sid?: string }).sid ?? "");
    const base = `/internal/assistant/sessions/${encodeURIComponent(sid)}`;
    let ended = false, error: string | null = null;
    const timers: NodeJS.Timeout[] = [];
    // токени для обліку вартості: накопичені, тож достатньо, щоб дійшов останній запит
    let usage: object | null = null, sending = Promise.resolve();
    const report = () => { const u = usage; if (u) sending = sending.then(() => call(`${base}/usage`, u)).then(() => {}, () => {}); return sending; };
    const finish = async (reason: string) => {
      if (ended) return;
      ended = true;
      timers.forEach(clearTimeout);
      await report();
      await call(`${base}/end`, { reason, error }).catch(() => {});     // API закриває кімнату для всіх
      ctx.shutdown(reason);
    };

    try {
      const cfg = await call<AssistantAgentConfig>(base);
      await ctx.connect();
      const session = new voice.AgentSession({ llm: model(cfg), userAwayTimeout: AWAY_S });

      /** Попрощатись і закрити, коли договорить (або за BYE_MS, якщо модель промовчала). */
      let closing = false;
      const close = (reason: string) => {
        if (closing) return;
        closing = true;
        let spoke = session.agentState === "speaking";
        session.on(EV.AgentStateChanged, (e) => {
          if (e.newState === "speaking") spoke = true;
          else if (spoke && e.oldState === "speaking") setTimeout(() => void finish(reason), 700);
        });
        timers.push(setTimeout(() => { if (session.agentState !== "speaking") void finish(reason); }, BYE_MS), setTimeout(() => void finish(reason), BYE_MS * 3));
      };

      const tools = cfg.tools.map((t) => llm.tool({
        name: t.name, description: t.description, parameters: t.parameters as never,
        execute: async (args: unknown) => (await call<{ result: string }>(`${base}/tool`, { name: t.name, args: args ?? {} }).catch((e) => ({ result: `Помилка: ${String(e)}` }))).result,
      }));
      const endCall = llm.tool({
        name: "end_call", description: "Завершити розмову, коли гість попрощався або йому більше нічого не треба.",
        execute: async () => { close("done"); return "Якщо ще не попрощався — скажи одне коротке прощання."; },
      });

      let away: NodeJS.Timeout | undefined;
      session.on(EV.UserStateChanged, (e) => {
        clearTimeout(away);
        if (e.newState !== "away" || closing) return;
        session.generateReply({ instructions: "Гість мовчить. Одним реченням спитай, чи він ще тут." });
        away = setTimeout(() => void finish("silence"), AWAY_S * 1000);
        timers.push(away);
      });
      session.on(EV.Error, (e) => {
        const err = e.error as { message?: string; error?: { message?: string } } | undefined;
        error = err?.error?.message ?? err?.message ?? String(e.error);
      });
      session.on(EV.SessionUsageUpdated, (e) => {
        const llmUsage = e.usage.modelUsage.find((m) => m.type === "llm_usage");
        if (llmUsage) { usage = llmUsage; void report(); }
      });
      session.on(EV.Close, (e) => { void finish(e.reason === voice.CloseReason.ERROR ? "error" : e.reason === voice.CloseReason.PARTICIPANT_DISCONNECTED ? "guest" : String(e.reason)); });

      await session.start({
        agent: new voice.Agent({ instructions: cfg.instructions, tools: [...tools, endCall] }),
        room: ctx.room,
        // у кімнаті ще й телевізори: слухаємо лише гостя
        inputOptions: { participantIdentity: ASSISTANT_GUEST, closeOnDisconnect: true },
      });
      // голос із ТБ: мікрофон тоді мовчить, тож перебити можна лише кнопкою
      ctx.room.on(RoomEvent.DataReceived, (_data, from, _kind, topic) => {
        if (topic === ASSISTANT_INTERRUPT_TOPIC && from?.identity === ASSISTANT_GUEST && !closing) session.interrupt();
      });
      timers.push(setTimeout(() => {
        session.generateReply({ instructions: "Час розмови вичерпано. Ввічливо скажи про це одним реченням і попрощайся." });
        close("limit");
      }, cfg.maxS * 1000));
      session.generateReply({ instructions: cfg.greeting ? `Почни розмову. Привітайся приблизно так: «${cfg.greeting}»` : "Почни розмову: коротко привітайся і спитай, чим допомогти." });
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      await finish("error");
    }
  },
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  cli.runApp(new ServerOptions({
    agent: fileURLToPath(import.meta.url), agentName: ASSISTANT_AGENT, numIdleProcesses: 1,
    initializeProcessTimeout: 30_000, jobMemoryWarnMB: 500,
  }));
}
