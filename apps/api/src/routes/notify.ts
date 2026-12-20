/**
 * Сповіщення від систем моніторингу мережі (Zabbix, Grafana, Uptime Kuma, власні скрипти) на екран закладу.
 * Як голосові з телеграм-бота: аудіо -> ffmpeg у MP3 -> /media/voice (доба) -> WS `tg_message` -> ТБ грає з
 * сигналом і притишенням радіо; або текст -> банер унизу екрана. Сторінку ТБ міняти не треба.
 *
 * Кабінет (адмін організації):
 *   GET    /api/orgs/:orgId/screens/:screenId/notify        -> { enabled }
 *   POST   /api/orgs/:orgId/screens/:screenId/notify-token  -> { token, url } — ключ показується один раз, старий перестає діяти
 *   DELETE /api/orgs/:orgId/screens/:screenId/notify-token  -> вимкнути
 * Моніторинг (ключ — у шляху або в `Authorization: Bearer`, бо не кожна система вміє заголовки):
 *   POST /api/hooks/notify[/:token]
 *     audio/* або application/octet-stream — сире аудіо (будь-що, що прочитає ffmpeg); ?from= — підпис на екрані
 *     multipart/form-data — файл `audio` і/або поля `text`, `from`
 *     application/json — { text, from? } (лише банер) або { audio: base64, from? }
 *   -> { ok, kind, viewers } — скільки телевізорів зараз показують екран
 * У базі лише sha256 ключа (screens.notify_token_hash).
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { and, eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { screens } from "../db/schema.ts";
import { requireRole } from "../orgs/service.ts";
import { requireUser } from "../auth/plugin.ts";
import { ffmpegToMp3, saveVoice } from "../telegram/audio.ts";
import { bannerSeconds } from "../telegram/bot.ts";
import { randomToken, sha256 } from "../lib/crypto.ts";
import { badRequest, notFound, unauthorized } from "../lib/errors.ts";
import { member, orgScreenParams, type Deps } from "./common.ts";

/** Для журналу запитів: ключ у шляху замінюється маскою. */
export const redactNotifyUrl = (url: string) => url.replace(/(\/api\/(?:hooks\/notify|public\/(?:felicity|eybond)\/setup)\/)[^/?]+/, "$1***");

/** 10 МБ — кілька хвилин навіть у WAV 16 кГц. */
export const NOTIFY_MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const MAX_TEXT = 300;
const DEFAULT_FROM = "Моніторинг";
const RAW_AUDIO = /^(audio\/[\w.+-]+|application\/octet-stream)\b/;

const fromSchema = z.string().trim().max(40).optional();
const jsonSchema = z.object({
  text: z.string().trim().min(1).max(MAX_TEXT).optional(),
  audio: z.string().max(Math.ceil(NOTIFY_MAX_AUDIO_BYTES * 4 / 3) + 16).optional(),
  from: fromSchema,
}).refine((b) => b.text || b.audio, "потрібне text або audio");

export async function notifyRoutes(app: FastifyInstance, deps: Deps) {
  const { db, store } = deps;
  const convert = deps.telegramConvert ?? ffmpegToMp3;

  // --- кабінет --------------------------------------------------------------------------------------------------

  app.get("/api/orgs/:orgId/screens/:screenId/notify", async (req) => {
    const { orgId, screenId } = await member(deps, req, orgScreenParams, "staff");
    const [s] = await db.select({ h: screens.notifyTokenHash }).from(screens).where(and(eq(screens.id, screenId), eq(screens.orgId, orgId)));
    if (!s) throw notFound("Screen not found");
    return { enabled: !!s.h };
  });

  const setHash = async (req: FastifyRequest, hash: string | null) => {
    const u = requireUser(req); const { orgId, screenId } = orgScreenParams.parse(req.params);
    await requireRole(db, orgId, u.id, "admin");
    const [s] = await db.update(screens).set({ notifyTokenHash: hash }).where(and(eq(screens.id, screenId), eq(screens.orgId, orgId))).returning({ id: screens.id });
    if (!s) throw notFound("Screen not found");
  };
  app.post("/api/orgs/:orgId/screens/:screenId/notify-token", async (req) => {
    const token = `ntf_${randomToken(24)}`;
    await setHash(req, sha256(token));
    return { token, url: `${deps.publicUrl.replace(/\/$/, "")}/api/hooks/notify/${token}` };
  });
  app.delete("/api/orgs/:orgId/screens/:screenId/notify-token", async (req, reply) => {
    await setHash(req, null);
    return reply.code(204).send();
  });

  // --- прийом від моніторингу -----------------------------------------------------------------------------------

  app.addContentTypeParser(RAW_AUDIO, { parseAs: "buffer", bodyLimit: NOTIFY_MAX_AUDIO_BYTES }, (_req, body, done) => done(null, body));

  const screenOf = async (req: FastifyRequest): Promise<string> => {
    const p = (req.params as { token?: string }).token;
    const h = String(req.headers.authorization ?? "");
    const token = p ?? (h.startsWith("Bearer ") ? h.slice(7).trim() : "");
    if (token.length < 20) throw unauthorized("Notify token required");
    const [s] = await db.select({ id: screens.id }).from(screens).where(eq(screens.notifyTokenHash, sha256(token)));
    if (!s) throw unauthorized("Unknown notify token");
    return s.id;
  };

  const handler = async (req: FastifyRequest) => {
    const screenId = await screenOf(req);
    const q = z.object({ from: fromSchema, text: z.string().trim().max(MAX_TEXT).optional() }).parse(req.query);
    let audio: Buffer | null = null, text = q.text || undefined, from = q.from;

    if (req.isMultipart()) {
      for await (const part of req.parts({ limits: { fileSize: NOTIFY_MAX_AUDIO_BYTES, files: 1 } })) {
        if (part.type === "file") {
          audio = await part.toBuffer();
          if (part.file.truncated) throw badRequest(`Audio is larger than ${NOTIFY_MAX_AUDIO_BYTES / 1024 / 1024} MB`, "too_large");
        } else if (part.fieldname === "text") text = z.string().trim().max(MAX_TEXT).parse(part.value) || undefined;
        else if (part.fieldname === "from") from = fromSchema.parse(part.value);
      }
    } else if (Buffer.isBuffer(req.body)) {
      audio = req.body;
    } else {
      const b = jsonSchema.parse(req.body);
      text = b.text ?? text; from = b.from ?? from;
      if (b.audio) audio = Buffer.from(b.audio, "base64");
    }
    from ||= DEFAULT_FROM;
    if (audio && audio.length === 0) audio = null;
    if (!audio && !text) throw badRequest("Send audio and/or text", "empty");

    if (audio) {
      let mp3: Buffer;
      try { mp3 = await convert(audio); }
      catch (e) { req.log.warn({ err: String(e), screenId }, "notify: audio convert failed"); throw badRequest("Cannot decode audio", "bad_audio"); }
      const url = `/media/${await saveVoice(deps.mediaRoot, `ntf-${randomBytes(9).toString("base64url")}`, mp3)}`;
      await store.sendToScreen(screenId, { type: "tg_message", kind: "voice", url, from, durationS: 0 });
    }
    // текст разом з аудіо теж показуємо банером: на екрані видно, про що голос
    if (text) await store.sendToScreen(screenId, { type: "tg_message", kind: "text", text, from, seconds: bannerSeconds(text) });
    req.log.info({ screenId, from, audio: audio?.length ?? 0, text: !!text }, "notify: delivered");
    return { ok: true, kind: audio ? (text ? "voice+text" : "voice") : "text", viewers: (await store.viewers(screenId)).length };
  };

  // ліміт за ключем: зациклений моніторинг не має засипати екран
  const opts = {
    bodyLimit: Math.ceil(NOTIFY_MAX_AUDIO_BYTES * 4 / 3) + 64 * 1024,
    config: { rateLimit: { max: 30, timeWindow: "1 minute", keyGenerator: (r: FastifyRequest) => (r.params as { token?: string }).token ?? String(r.headers.authorization ?? r.ip) } },
  };
  app.post("/api/hooks/notify", opts, handler);
  app.post("/api/hooks/notify/:token", opts, handler);
}
