import type { FastifyInstance } from "fastify";
import { z } from "zod";
import * as power from "../power/service.ts";
import { TUYA_REGIONS } from "../tuya/client.ts";
import { member, orgParams, type Deps } from "./common.ts";

const tuyaId = z.string().regex(/^[A-Za-z0-9]{6,64}$/);
const code = z.string().regex(/^switch(_\d{1,2})?$/);
const ruleParams = orgParams.extend({ id: z.uuid() });
const ruleBody = z.object({
  deviceId: z.string().min(1).max(64),
  tuyaDeviceId: tuyaId,
  tuyaName: z.string().max(100).optional(),
  code: code.optional(),
  trigger: z.enum(["grid_down", "soc_below"]),
  socBelow: z.number().int().min(5).max(95).nullable().optional(),
  delayS: z.number().int().min(0).max(3600).optional(),
  restore: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

/** Розумні розетки (Tuya): лише адмін — ці кнопки вмикають і вимикають реальні прилади. */
export async function powerRoutes(app: FastifyInstance, deps: Deps) {
  const { db } = deps;
  const make = deps.tuya;

  app.get("/api/tuya/regions", async () => Object.entries(TUYA_REGIONS).map(([id, r]) => ({ id, label: r.label })));

  app.get("/api/orgs/:orgId/tuya", async (req) => {
    const { orgId } = await member(deps, req, orgParams, "admin");
    return power.getSettings(db, orgId);
  });
  app.put("/api/orgs/:orgId/tuya", { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    const { orgId } = await member(deps, req, orgParams, "admin");
    const body = z.object({ region: z.string().max(4), accessId: z.string().trim().min(8).max(64), accessSecret: z.string().trim().min(8).max(128) }).parse(req.body);
    return power.saveSettings(db, orgId, body, make);
  });
  app.delete("/api/orgs/:orgId/tuya", async (req, reply) => {
    const { orgId } = await member(deps, req, orgParams, "admin");
    await power.deleteSettings(db, orgId);
    return reply.code(204).send();
  });
  app.get("/api/orgs/:orgId/tuya/devices", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const { orgId } = await member(deps, req, orgParams, "admin");
    return { devices: await power.listDevices(db, orgId, make) };
  });
  app.post("/api/orgs/:orgId/tuya/devices/:tuyaId/switch", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) => {
    const { orgId, tuyaId: id } = await member(deps, req, orgParams.extend({ tuyaId }), "admin");
    const body = z.object({ code, value: z.boolean() }).parse(req.body);
    await power.setSwitch(db, orgId, id, body.code, body.value, make);
    return { ok: true };
  });

  app.get("/api/orgs/:orgId/power-rules", async (req) => {
    const { orgId } = await member(deps, req, orgParams, "admin");
    return power.listRules(db, orgId);
  });
  app.post("/api/orgs/:orgId/power-rules", async (req) => {
    const { orgId } = await member(deps, req, orgParams, "admin");
    return power.createRule(db, orgId, ruleBody.parse(req.body));
  });
  app.patch("/api/orgs/:orgId/power-rules/:id", async (req) => {
    const { orgId, id } = await member(deps, req, ruleParams, "admin");
    return power.updateRule(db, orgId, id, ruleBody.partial().parse(req.body));
  });
  app.delete("/api/orgs/:orgId/power-rules/:id", async (req, reply) => {
    const { orgId, id } = await member(deps, req, ruleParams, "admin");
    await power.deleteRule(db, orgId, id);
    return reply.code(204).send();
  });
}
