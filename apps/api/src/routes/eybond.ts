import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { createSetupToken, enrollStatus, tokenOrg } from "../enroll/common.ts";
import { enrollLogger, eybondScript } from "../eybond/enroll.ts";
import { linkState, requestRestore } from "../eybond/provision.ts";
import { EYBOND_HW } from "../eybond/session.ts";
import { bearer, member, orgDeviceParams, orgParams, sendScript, sendScriptError, type Deps } from "./common.ts";

/** Підключення логерів EASUN / SmartESS однією командою (eybond/enroll.ts) і повернення їх на SmartESS. */
export async function eybondRoutes(app: FastifyInstance, deps: Deps) {
  const { db } = deps;
  const { host, port } = deps.eybondHome ?? { host: new URL(deps.publicUrl).hostname, port: 8899 };
  const api = deps.publicUrl.replace(/\/$/, "");

  app.post("/api/orgs/:orgId/eybond/setup", async (req) => {
    const { orgId, u } = await member(deps, req, orgParams, "admin");
    const { token, expiresAt } = await createSetupToken(db, "eybond", orgId, u.id);
    const url = `${api}/api/public/eybond/setup/${token}`;
    return { url, command: `irm ${url} | iex`, expiresAt, server: `${host}:${port}` };
  });
  app.post("/api/orgs/:orgId/devices/:deviceId/eybond/restore", async (req, reply) => {
    const { orgId, deviceId } = await member(deps, req, orgDeviceParams, "admin");
    await requestRestore(db, orgId, deviceId, EYBOND_HW);
    deps.eybondKick?.(deviceId);          // логер перепідключиться, і адресу буде записано на початку зʼєднання
    return reply.code(202).send({ ok: true });
  });

  app.get("/api/public/eybond/setup/:token", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { token } = z.object({ token: z.string().max(80) }).parse(req.params);
    try {
      const t = await tokenOrg(db, "eybond", token);
      return sendScript(reply, eybondScript({ api, token, host, port, expiresAt: t.expiresAt }));
    } catch (e) { return sendScriptError(reply, e); }
  });
  app.post("/api/public/eybond/enroll", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const { pn } = z.object({ pn: z.string().max(40) }).parse(req.body);
    return enrollLogger(db, bearer(req.headers.authorization), pn.trim().toUpperCase());
  });
  app.get("/api/public/eybond/enroll/:deviceId", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req) => {
    const { deviceId } = z.object({ deviceId: z.string().regex(/^[0-9a-f]{12}$/) }).parse(req.params);
    const { since } = z.object({ since: z.iso.datetime({ offset: true }) }).parse(req.query);
    return { ...(await enrollStatus(db, "eybond", bearer(req.headers.authorization), deviceId, new Date(since))), ...(await linkState(db, deviceId)) };
  });
}
