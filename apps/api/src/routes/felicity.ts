import type { FastifyInstance } from "fastify";
import { z } from "zod";
import * as enroll from "../felicity/enroll.ts";
import { HttpError, unauthorized } from "../lib/errors.ts";
import { member, orgParams, type Deps } from "./common.ts";

const bearer = (h: string | undefined) => {
  const m = /^Bearer\s+(\S+)$/i.exec(h ?? "");
  if (!m) throw unauthorized("Потрібен токен");
  return m[1]!;
};

/**
 * Підключення логерів Felicity скриптом (felicity/enroll.ts). Адмін бере команду; скрипт і його
 * запити — публічні, з одноразовим токеном у шляху чи в Authorization.
 */
export async function felicityRoutes(app: FastifyInstance, deps: Deps) {
  const { db } = deps;
  const host = deps.felicity?.host ?? new URL(deps.publicUrl).hostname;
  const port = deps.felicity?.port ?? 18883;
  const api = deps.publicUrl.replace(/\/$/, "");

  app.post("/api/orgs/:orgId/felicity/setup", async (req) => {
    const { orgId, u } = await member(deps, req, orgParams, "admin");
    const { token, expiresAt } = await enroll.createSetupToken(db, orgId, u.id);
    const url = `${api}/api/public/felicity/setup/${token}`;
    return { url, command: `irm ${url} | iex`, expiresAt, server: `${host}:${port}` };
  });

  const script = (reply: import("fastify").FastifyReply, body: string) =>
    reply.header("content-type", "text/plain; charset=utf-8").header("cache-control", "no-store").send(body);

  app.get("/api/public/felicity/setup/:token", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { token } = z.object({ token: z.string().max(80) }).parse(req.params);
    try {
      const t = await enroll.tokenOrg(db, token);
      return script(reply, enroll.setupScript({ api, token, host, port, expiresAt: t.expiresAt }));
    } catch (e) {
      // скрипт іде в `| iex` — помилку віддаємо теж командою, щоб людина побачила текст, а не трасу
      if (e instanceof HttpError) return script(reply.code(e.statusCode), `Write-Host ${JSON.stringify(e.message).replace(/^"|"$/g, "'")} -ForegroundColor Red\n`);
      throw e;
    }
  });
  app.get("/api/public/felicity/restore", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (_req, reply) =>
    script(reply, enroll.setupScript({ api, token: null, host, port, expiresAt: null, restore: true })));

  app.post("/api/public/felicity/enroll", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const { wifiSN } = z.object({ wifiSN: z.string().max(40) }).parse(req.body);
    return enroll.enrollModule(db, bearer(req.headers.authorization), wifiSN.trim().toUpperCase());
  });
  app.get("/api/public/felicity/enroll/:deviceId", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const { deviceId } = z.object({ deviceId: z.string().regex(/^[0-9a-f]{12}$/) }).parse(req.params);
    const { since } = z.object({ since: z.iso.datetime({ offset: true }) }).parse(req.query);
    return enroll.enrollStatus(db, bearer(req.headers.authorization), deviceId, new Date(since));
  });
}
