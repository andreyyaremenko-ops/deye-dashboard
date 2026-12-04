/**
 * Розмовний аватар, етап 1 (без відео).
 *  ТБ:     GET  /api/public/screens/:token/avatar          -> квиток для QR (або «офлайн» / «зайнято»)
 *  Гість:  POST /api/public/avatar/join {ticket}           -> сесія (одна на екран)
 *          POST /api/public/avatar/sessions/:sid/listening -> ТБ показує «слухаю»
 *          POST /api/public/avatar/sessions/:sid/speak     -> тіло — аудіо з MediaRecorder; відповідь, коли агент відповів
 *          POST /api/public/avatar/sessions/:sid/leave
 *  Агент:  WS   /ws/avatar/agent?token=                    -> репліки (лише API -> агент)
 *          GET  /api/avatar/agent/utterances/:id/audio     -> запис гостя
 *          POST /api/avatar/agent/utterances/:id/event     -> розпізнаний текст / відповідь (mp3 у base64) / помилка
 * Токени агентів — AVATAR_AGENT_TOKENS ("orgId=токен,..."), поки без кабінету.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  AVATAR_MAX_AUDIO_BYTES, AVATAR_QR_ROTATE_S, AVATAR_SESSION_IDLE_S, AVATAR_SESSION_MAX_S,
  type AvatarScreenMsg, type AvatarTicketInfo,
} from "@deye/shared/avatar";
import { screens } from "../db/schema.ts";
import { publicScreen } from "../screens/service.ts";
import { AvatarError, AvatarHub } from "../avatar/hub.ts";
import { buildVenue } from "../avatar/context.ts";
import { saveVoice } from "../telegram/audio.ts";
import { sha256 } from "../lib/crypto.ts";
import { notFound, unauthorized } from "../lib/errors.ts";
import { tokenParams, type Deps } from "./common.ts";

const STATUS: Record<AvatarError["code"], number> = { offline: 503, busy: 409, expired: 410, no_session: 410, pending: 409, timeout: 504, agent: 502 };
/** mp3 відповіді в base64: 5 МБ — це кілька хвилин мови, з запасом. */
const MAX_REPLY_B64 = 7 * 1024 * 1024;
const AUDIO_MIME = /^audio\/(webm|ogg|mp4|mpeg|wav|x-wav|aac|x-m4a)\b/;

/** "orgId=токен,orgId2=токен2" -> sha256(токен) -> orgId */
export function parseAgentTokens(raw: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const pair of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    const i = pair.indexOf("=");
    if (i <= 0) continue;
    const org = pair.slice(0, i).trim(), tok = pair.slice(i + 1).trim();
    if (org && tok.length >= 24) out.set(sha256(tok), org);
  }
  return out;
}

export async function avatarRoutes(app: FastifyInstance, deps: Deps) {
  const { db, store } = deps;
  const agents = deps.avatarAgents ?? new Map<string, string>();
  const toScreen = (screenId: string, msg: AvatarScreenMsg) => { void store.sendToScreen(screenId, msg); };
  const hub = deps.avatarHub ?? new AvatarHub({ onSessionEnd: (s) => toScreen(s.screenId, { type: "avatar_state", state: "idle" }) });
  app.addHook("onClose", async () => { if (!deps.avatarHub) hub.close(); });

  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof AvatarError) return reply.code(STATUS[e.code]).send({ error: e.code, message: e.message });
    throw e;
  };
  const agentOrg = (req: FastifyRequest): string => {
    const h = String(req.headers.authorization ?? "");
    const tok = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
    const org = tok ? agents.get(sha256(tok)) : undefined;
    if (!org) throw unauthorized();
    return org;
  };
  /** Екран за view-токеном + чи є на ньому віджет аватара. */
  const screenByToken = async (token: string) => {
    const [row] = await db.select({ id: screens.id, orgId: screens.orgId, config: screens.config }).from(screens).where(eq(screens.viewToken, token));
    if (!row) throw notFound("Screen not found");
    const cfg = row.config as { scenes?: { widgets?: { type?: string }[] }[]; widgets?: { type?: string }[] } | null;
    const widgets = [...(cfg?.widgets ?? []), ...(cfg?.scenes ?? []).flatMap((s) => s.widgets ?? [])];
    return { id: row.id, orgId: row.orgId, hasAvatar: widgets.some((w) => w.type === "avatar") };
  };

  // аудіо з телефона — сирим тілом; лише в цьому плагіні
  app.addContentTypeParser(AUDIO_MIME, { parseAs: "buffer", bodyLimit: AVATAR_MAX_AUDIO_BYTES }, (_req, body, done) => done(null, body));

  // --- ТБ ---

  app.get("/api/public/screens/:token/avatar", async (req): Promise<AvatarTicketInfo> => {
    const { token } = tokenParams.parse(req.params);
    const s = await screenByToken(token);
    if (!s.hasAvatar) throw notFound("No avatar on this screen");
    const online = hub.online(s.orgId);
    const busy = online && !!hub.activeSession(s.id);
    if (!online || busy) return { online, busy, url: null, refreshS: busy ? 15 : 30 };
    const t = hub.ticketFor(s.id, s.orgId);
    const left = Math.max(5, Math.ceil((t.issuedAt + AVATAR_QR_ROTATE_S * 1000 - Date.now()) / 1000));
    return { online, busy, url: `${deps.publicUrl.replace(/\/$/, "")}/a/${t.ticket}`, refreshS: left };
  });

  // --- гість ---

  const sidParams = z.object({ sid: z.string().min(16).max(64) });

  app.post("/api/public/avatar/join", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { ticket } = z.object({ ticket: z.string().min(8).max(40) }).parse(req.body);
    try {
      const s = hub.join(ticket);
      const [row] = await db.select({ name: screens.name }).from(screens).where(eq(screens.id, s.screenId));
      toScreen(s.screenId, { type: "avatar_state", state: "guest" });
      return { sessionId: s.id, screenName: row?.name ?? "", idleS: AVATAR_SESSION_IDLE_S, maxS: AVATAR_SESSION_MAX_S };
    } catch (e) { return fail(reply, e); }
  });

  app.post("/api/public/avatar/sessions/:sid/listening", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { sid } = sidParams.parse(req.params);
    const { on } = z.object({ on: z.boolean() }).parse(req.body);
    try {
      const s = hub.touch(sid);
      if (!s.pending) toScreen(s.screenId, { type: "avatar_state", state: on ? "listening" : "guest" });
      return { ok: true };
    } catch (e) { return fail(reply, e); }
  });

  app.post("/api/public/avatar/sessions/:sid/speak", { bodyLimit: AVATAR_MAX_AUDIO_BYTES, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { sid } = sidParams.parse(req.params);
    const mime = String(req.headers["content-type"] ?? "").split(";")[0]!.trim();
    const audio = req.body;
    if (!Buffer.isBuffer(audio) || audio.length < 1000) return reply.code(400).send({ error: "empty", message: "Запис порожній — тримайте кнопку, поки говорите" });
    try {
      const s = hub.touch(sid);
      const [row] = await db.select({ viewToken: screens.viewToken }).from(screens).where(eq(screens.id, s.screenId));
      if (!row) { hub.endSession(sid); return reply.code(410).send({ error: "no_session", message: "Екран більше не існує" }); }
      const scr = await publicScreen(db, row.viewToken);
      const states = await store.getMany(scr.deviceIds);
      const alert = deps.feeds ? await deps.feeds.alertFor(scr.location) : null;
      const { reply: answer } = hub.speak(sid, audio, mime, buildVenue(scr, states, alert));
      toScreen(s.screenId, { type: "avatar_state", state: "thinking" });
      try {
        return await answer;
      } catch (e) {
        if (hub.activeSession(s.screenId)?.id === sid) toScreen(s.screenId, { type: "avatar_state", state: "guest" });
        throw e;
      }
    } catch (e) { return fail(reply, e); }
  });

  app.post("/api/public/avatar/sessions/:sid/leave", async (req) => {
    const { sid } = sidParams.parse(req.params);
    hub.endSession(sid);
    return { ok: true };
  });

  // --- агент ---

  app.get("/ws/avatar/agent", { websocket: true }, (socket, req) => {
    const tok = String((req.query as { token?: string }).token ?? "");
    const orgId = tok ? agents.get(sha256(tok)) : undefined;
    if (!orgId) { socket.close(1008, "bad token"); return; }
    const conn = { connId: randomUUID(), since: Date.now(), send: (m: unknown) => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(m)); } };
    const detach = hub.attachAgent(orgId, conn);
    // req.ip кидає, коли в сокета немає адреси (injectWS у тестах) — для логу це не причина рвати зʼєднання
    let ip = ""; try { ip = req.ip; } catch { /* ignore */ }
    app.log.info({ orgId, ip }, "avatar agent connected");
    conn.send({ type: "hello", orgId });
    const ping = setInterval(() => { if (socket.readyState === socket.OPEN) socket.ping(); }, 25_000);
    let done = false;
    const bye = () => { if (done) return; done = true; clearInterval(ping); detach(); app.log.info({ orgId }, "avatar agent disconnected"); };
    socket.on("close", bye);
    socket.on("error", bye);
  });

  const idParams = z.object({ id: z.string().min(8).max(40) });

  app.get("/api/avatar/agent/utterances/:id/audio", async (req, reply) => {
    const orgId = agentOrg(req);
    const { id } = idParams.parse(req.params);
    const u = hub.utterance(id, orgId);
    if (!u) throw notFound("Utterance not found");
    return reply.header("content-type", u.mime || "application/octet-stream").send(u.audio);
  });

  const eventSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("transcript"), text: z.string().max(2000) }),
    z.object({ kind: z.literal("reply"), text: z.string().max(4000), audio: z.string().max(MAX_REPLY_B64).nullable() }),
    z.object({ kind: z.literal("error"), message: z.string().max(500) }),
  ]);

  app.post("/api/avatar/agent/utterances/:id/event", { bodyLimit: MAX_REPLY_B64 + 64 * 1024 }, async (req) => {
    const orgId = agentOrg(req);
    const { id } = idParams.parse(req.params);
    const ev = eventSchema.parse(req.body);
    const u = hub.utterance(id, orgId);
    if (!u) throw notFound("Utterance not found");
    if (ev.kind === "transcript") { hub.setTranscript(id, ev.text); return { ok: true }; }
    if (ev.kind === "error") {
      app.log.warn({ orgId, id, message: ev.message }, "avatar agent error");
      hub.failUtterance(id, new AvatarError("agent", "Аватар не зміг відповісти. Спробуйте ще раз"));
      return { ok: true };
    }
    let url: string | null = null;
    if (ev.audio) {
      const mp3 = Buffer.from(ev.audio, "base64");
      if (mp3.length > 0) url = `/media/${await saveVoice(deps.mediaRoot, `avatar-${id}`, mp3)}`;
    }
    toScreen(u.screenId, { type: "avatar_reply", transcript: u.transcript, text: ev.text, url });
    hub.resolveUtterance(id, { text: ev.text, url });
    return { ok: true };
  });
}
