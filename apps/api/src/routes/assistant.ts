/**
 * Голосовий асистент.
 *  Кабінет: /api/orgs/:org/ai-keys, /api/orgs/:org/assistants (адмін)
 *  ТБ:      GET  /api/public/screens/:token/assistant/:id   -> QR або токен кімнати
 *  Телефон: GET  /api/public/assistant/tickets/:ticket, POST /api/public/assistant/join, POST …/sessions/:sid/leave
 *  Агент:   /internal/assistant/sessions/:sid[/tool|/end]   — лише docker-мережа і Bearer із секретом LiveKit
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { timingSafeEqual } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import {
  ASSISTANT_QR_ROTATE_S, ASSISTANT_SHOW_MAX, aiProviders, assistantShowables, assistantInputSchema, assistantUsageSchema,
  type AssistantAgentConfig, type AssistantJoin, type AssistantScreenInfo, type AssistantTicketInfo,
} from "@deye/shared/assistant";
import { AssistantHub, type Talk } from "../assistant/hub.ts";
import * as svc from "../assistant/service.ts";
import { callHttpTool } from "../assistant/tools.ts";
import { buildVenue } from "../avatar/context.ts";
import { aiKeys, devices, screens, telegramLinks } from "../db/schema.ts";
import { conflict, forbidden, HttpError, notFound, unauthorized } from "../lib/errors.ts";
import { publicScreen } from "../screens/service.ts";
import { isPrivate } from "./internal.ts";
import { member, orgParams, type Deps } from "./common.ts";

const MAX_STAFF_CALLS = 3;

export async function assistantRoutes(app: FastifyInstance, deps: Deps) {
  const { db, store } = deps;
  const lk = deps.assistant?.livekit;

  // --- кабінет ---
  const idParams = orgParams.extend({ id: z.uuid() });
  const keyParams = orgParams.extend({ provider: z.enum(aiProviders as [string, ...string[]]) });

  app.get("/api/orgs/:orgId/ai-keys", async (req) => { const { orgId } = await member(deps, req, orgParams, "admin"); return svc.listKeys(db, orgId); });
  app.put("/api/orgs/:orgId/ai-keys/:provider", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    const { orgId, provider } = await member(deps, req, keyParams, "admin");
    const { key } = z.object({ key: z.string().trim().regex(/^[\x21-\x7e]{20,300}$/, "схоже, це не ключ") }).parse(req.body);
    await svc.saveKey(db, orgId, provider as "openai", key, deps.assistant?.fetch);
    return svc.listKeys(db, orgId);
  });
  app.delete("/api/orgs/:orgId/ai-keys/:provider", async (req) => {
    const { orgId, provider } = await member(deps, req, keyParams, "admin");
    await svc.deleteKey(db, orgId, provider as "openai");
    return svc.listKeys(db, orgId);
  });
  app.get("/api/orgs/:orgId/assistants", async (req) => { const { orgId } = await member(deps, req, orgParams, "admin"); return { configured: !!lk, items: await svc.list(db, orgId), recent: await svc.recentTalks(db, orgId) }; });
  app.post("/api/orgs/:orgId/assistants", async (req, reply) => {
    const { orgId } = await member(deps, req, orgParams, "admin");
    return reply.code(201).send(await svc.create(db, orgId, assistantInputSchema.parse(req.body)));
  });
  app.put("/api/orgs/:orgId/assistants/:id", async (req) => {
    const { orgId, id } = await member(deps, req, idParams, "admin");
    return svc.update(db, orgId, id, assistantInputSchema.parse(req.body));
  });
  app.delete("/api/orgs/:orgId/assistants/:id", async (req, reply) => {
    const { orgId, id } = await member(deps, req, idParams, "admin");
    await svc.remove(db, orgId, id);
    return reply.code(204).send();
  });

  // --- розмови ---
  const poke = (t: Talk, live: boolean) => { void store.sendToScreen(t.screenId, { type: "assistant", assistantId: t.assistantId, live, show: live ? t.show : [] }); };
  const finish = async (sid: string, reason: string, error: string | null = null) => {
    const t = hub.end(sid);
    if (!t) return;
    poke(t, false);
    await svc.closeSession(db, t.rowId, Math.min(t.maxS + 15, Math.round((Date.now() - t.startedAt) / 1000)), reason, error);
    await lk?.closeRoom(sid);
  };
  const hub = new AssistantHub({ onExpire: (t) => { finish(t.sid, "limit").catch((e) => app.log.warn({ err: String(e) }, "assistant: не вдалося закрити розмову")); } });
  app.addHook("onClose", async () => hub.close());

  /** Чи можна зараз почати розмову: є LiveKit, асистент увімкнений, ключ доданий, денний ліміт не вичерпано. */
  const available = async (assistantId: string, orgId: string) => {
    const a = lk ? await svc.get(db, assistantId) : null;
    if (!a || a.orgId !== orgId || !a.config.enabled) return null;
    const [k] = await db.select({ p: aiKeys.provider }).from(aiKeys).where(and(eq(aiKeys.orgId, orgId), eq(aiKeys.provider, a.config.provider)));
    const leftS = a.config.dailyMinutes * 60 - await svc.usedToday(db, assistantId);
    return k && leftS >= 30 ? { a, maxS: Math.min(a.config.maxMinutes * 60, leftS) } : null;
  };

  app.get("/api/public/screens/:token/assistant/:id", async (req): Promise<AssistantScreenInfo> => {
    const { token, id } = z.object({ token: z.string().min(10).max(100), id: z.uuid() }).parse(req.params);
    const [row] = await db.select({ id: screens.id, orgId: screens.orgId, config: screens.config }).from(screens).where(eq(screens.viewToken, token));
    const cfg = row?.config as { scenes?: { widgets?: W[] }[]; widgets?: W[] } | undefined;
    const onScreen = [...(cfg?.widgets ?? []), ...(cfg?.scenes ?? []).flatMap((s) => s.widgets ?? [])].some((w) => w.type === "assistant" && w.props?.assistantId === id);
    if (!row || !onScreen) throw notFound("No assistant on this screen");
    const place = { screenId: row.id, assistantId: id, orgId: row.orgId };
    const t = hub.active(place);
    if (t && lk) {
      const a = await svc.get(db, id);
      return { state: "live", name: a?.config.name ?? "", url: null, refreshS: 15,
        room: { sid: t.sid, url: lk.publicUrl, token: await lk.tvToken(t.sid, t.maxS + 60), sound: a?.config.sound ?? "phone", show: t.show } };
    }
    const av = await available(id, row.orgId);
    if (!av) return { state: "off", name: "", url: null, refreshS: 30, room: null };
    const k = hub.ticketFor(place);
    return { state: "ready", name: av.a.config.name, url: `${deps.publicUrl.replace(/\/$/, "")}/t/${k.ticket}`, room: null,
      refreshS: Math.max(5, Math.ceil((k.issuedAt + ASSISTANT_QR_ROTATE_S * 1000 - Date.now()) / 1000)) };
  });
  type W = { type?: string; props?: Record<string, unknown> };

  const expired = () => new HttpError(410, "QR-код застарів — відскануйте новий з екрана", "expired");
  const ticketParam = z.object({ ticket: z.string().min(8).max(40) });
  app.get("/api/public/assistant/tickets/:ticket", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req): Promise<AssistantTicketInfo> => {
    const t = hub.peek(ticketParam.parse(req.params).ticket);
    const a = t && await svc.get(db, t.assistantId);
    if (!t || !a) throw expired();
    const [s] = await db.select({ name: screens.name }).from(screens).where(eq(screens.id, t.screenId));
    return { name: a.config.name, screenName: s?.name ?? "", sound: a.config.sound, maxMinutes: a.config.maxMinutes };
  });
  app.post("/api/public/assistant/join", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req): Promise<AssistantJoin> => {
    const t = hub.peek(ticketParam.parse(req.body).ticket);
    if (!t || !lk) throw expired();
    if (!hub.reserve(t)) throw conflict("Зараз з асистентом розмовляє інший гість. Спробуйте за хвилину", "busy");
    try {
      const av = await available(t.assistantId, t.orgId);
      if (!av) throw new HttpError(503, "Асистент зараз недоступний", "offline");
      const talk = hub.start(t, await svc.openSession(db, t.assistantId, av.a.config.model), av.maxS);
      try { await lk.openRoom(talk.sid); }
      catch (e) {
        await finish(talk.sid, "error", `LiveKit: ${String(e)}`);
        throw new HttpError(503, "Асистент зараз недоступний", "offline");
      }
      poke(talk, true);
      return { sid: talk.sid, url: lk.publicUrl, token: await lk.guestToken(talk.sid, talk.maxS + 60) };
    } finally { hub.release(t); }
  });
  const sidParams = z.object({ sid: z.string().regex(/^as-[A-Za-z0-9_-]{16,40}$/) });
  app.post("/api/public/assistant/sessions/:sid/leave", async (req) => { await finish(sidParams.parse(req.params).sid, "guest"); return { ok: true }; });

  // --- агент ---
  const secret = deps.assistant ? Buffer.from(`Bearer ${deps.assistant.internalSecret}`) : null;
  const agentAuth = (req: FastifyRequest) => {
    if (!isPrivate(req.ip)) throw forbidden();
    const got = Buffer.from(String(req.headers.authorization ?? ""));
    if (!secret || got.length !== secret.length || !timingSafeEqual(got, secret)) throw unauthorized();
  };
  const agentTalk = (req: FastifyRequest): Talk => {
    agentAuth(req);
    const t = hub.talk(sidParams.parse(req.params).sid);
    if (!t) throw notFound("Розмову завершено");
    return t;
  };
  const screenOf = async (t: Talk) => {
    const [row] = await db.select({ viewToken: screens.viewToken }).from(screens).where(eq(screens.id, t.screenId));
    if (!row) throw notFound("Екрана вже немає");
    return publicScreen(db, row.viewToken);
  };

  /** Що цей асистент може показати: назви пристроїв — з БД, на ТБ їх немає. */
  const showables = async (scr: Awaited<ReturnType<typeof screenOf>>) => {
    const names = scr.deviceIds.length ? await db.select({ id: devices.id, name: devices.name }).from(devices).where(inArray(devices.id, scr.deviceIds)) : [];
    return assistantShowables(scr.config, (id) => names.find((n) => n.id === id)?.name ?? null);
  };

  app.get("/internal/assistant/sessions/:sid", async (req): Promise<AssistantAgentConfig> => {
    const t = agentTalk(req);
    const a = await svc.get(db, t.assistantId);
    const [k] = a ? await db.select({ key: aiKeys.key }).from(aiKeys).where(and(eq(aiKeys.orgId, t.orgId), eq(aiKeys.provider, a.config.provider))) : [];
    if (!a || !k) throw notFound("Асистента чи ключ видалено");
    const scr = await screenOf(t);
    const c = a.config;
    return { provider: c.provider, model: c.model, voice: c.voice, apiKey: k.key, greeting: c.greeting, tools: svc.agentTools(c, await showables(scr)),
      instructions: svc.instructions(c, { name: scr.name, place: scr.location?.name ?? null }), maxS: Math.max(10, Math.round(t.maxS - (Date.now() - t.startedAt) / 1000)) };
  });
  app.post("/internal/assistant/sessions/:sid/tool", async (req) => {
    const t = agentTalk(req);
    const { name, args } = z.object({ name: z.string().max(40), args: z.record(z.string(), z.unknown()).default({}) }).parse(req.body);
    const a = await svc.get(db, t.assistantId);
    try {
      const own = a?.config.tools.find((x) => x.name === name);
      if (own) return { result: await (deps.assistant?.callTool ?? callHttpTool)(own, args) };
      if (!a?.config.builtins.includes(name as "get_menu")) return { result: "Помилка: такого тула немає" };
      if (name === "notify_staff") return { result: await notifyStaff(t, a.config.name, String(args.message ?? "")) };
      const scr = await screenOf(t);
      if (name === "show_on_screen") {
        const all = await showables(scr);
        const want = (Array.isArray(args.items) ? args.items : []).map(String).slice(0, ASSISTANT_SHOW_MAX);
        const ok = all.filter((s) => want.includes(s.id));
        if (want.length && !ok.length) return { result: "Помилка: такого на цьому екрані немає" };
        t.show = ok.map((s) => s.id);
        poke(t, true);
        return { result: ok.length ? `На екрані: ${ok.map((s) => s.label).join("; ")}` : "З екрана прибрано" };
      }
      const venue = buildVenue(scr, await store.getMany(scr.deviceIds), deps.feeds ? await deps.feeds.alertFor(scr.location) : null);
      return { result: svc.venueAnswer(name as "get_menu", venue) };
    } catch (e) {
      app.log.warn({ sid: t.sid, tool: name, err: String(e) }, "assistant: тул не спрацював");
      return { result: `Помилка: ${e instanceof Error ? e.message : "тул недоступний"}` };
    }
  });
  // токени з початку розмови; приходять після кожної відповіді моделі і ще раз наприкінці, коли розмову вже закрито
  app.post("/internal/assistant/sessions/:sid/usage", async (req) => {
    agentAuth(req);
    const rowId = hub.rowOf(sidParams.parse(req.params).sid);
    if (!rowId) throw notFound("Розмову завершено");
    await svc.saveUsage(db, rowId, assistantUsageSchema.parse(req.body));
    return { ok: true };
  });
  app.post("/internal/assistant/sessions/:sid/end", async (req) => {
    const t = agentTalk(req);
    const { reason, error } = z.object({ reason: z.string().max(200), error: z.string().max(2000).nullable().default(null) }).parse(req.body);
    if (error) app.log.warn({ sid: t.sid, assistantId: t.assistantId, error }, "assistant: розмова впала");
    await finish(t.sid, reason, error);
    return { ok: true };
  });

  async function notifyStaff(t: Talk, name: string, message: string): Promise<string> {
    const text = message.trim().slice(0, 600);
    if (!text) return "Помилка: порожнє повідомлення";
    if (t.staffCalls >= MAX_STAFF_CALLS) return "Помилка: персонал уже сповіщено кілька разів, більше не надсилаю";
    const links = deps.telegram ? await db.select({ id: telegramLinks.tgUserId }).from(telegramLinks).where(eq(telegramLinks.orgId, t.orgId)) : [];
    if (!links.length) return "Помилка: нікому надіслати, Telegram не привʼязано. Порадь гостю звернутись до працівника особисто";
    t.staffCalls++;
    const [scr] = await db.select({ name: screens.name }).from(screens).where(eq(screens.id, t.screenId));
    const sent = await Promise.allSettled(links.map((l) => deps.telegram!.client.sendMessage(l.id, `🔔 ${name} · екран «${scr?.name ?? ""}»\n${text}`)));
    return sent.some((s) => s.status === "fulfilled") ? "Надіслано персоналу" : "Помилка: повідомлення не доставлено";
  }
}
