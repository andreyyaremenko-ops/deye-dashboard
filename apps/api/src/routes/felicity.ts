import type { FastifyInstance } from "fastify";
import { z } from "zod";
import * as enroll from "../felicity/enroll.ts";
import { createSetupToken, enrollStatus, tokenOrg } from "../enroll/common.ts";
import { bearer, member, orgParams, sendScript, sendScriptError, type Deps } from "./common.ts";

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
    const { token, expiresAt } = await createSetupToken(db, "felicity", orgId, u.id);
    const url = `${api}/api/public/felicity/setup/${token}`;
    return { url, command: `irm ${url} | iex`, expiresAt, server: `${host}:${port}` };
  });

  app.get("/api/public/felicity/setup/:token", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { token } = z.object({ token: z.string().max(80) }).parse(req.params);
    try {
      const t = await tokenOrg(db, "felicity", token);
      return sendScript(reply, enroll.setupScript({ api, token, host, port, expiresAt: t.expiresAt }));
    } catch (e) {
      return sendScriptError(reply, e);
    }
  });
  app.get("/api/public/felicity/restore", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (_req, reply) =>
    sendScript(reply, enroll.setupScript({ api, token: null, host, port, expiresAt: null, restore: true })));

  app.post("/api/public/felicity/enroll", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const { wifiSN } = z.object({ wifiSN: z.string().max(40) }).parse(req.body);
    return enroll.enrollModule(db, bearer(req.headers.authorization), wifiSN.trim().toUpperCase());
  });
  app.get("/api/public/felicity/enroll/:deviceId", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const { deviceId } = z.object({ deviceId: z.string().regex(/^[0-9a-f]{12}$/) }).parse(req.params);
    const { since } = z.object({ since: z.iso.datetime({ offset: true }) }).parse(req.query);
    return enrollStatus(db, "felicity", bearer(req.headers.authorization), deviceId, new Date(since));
  });
}
