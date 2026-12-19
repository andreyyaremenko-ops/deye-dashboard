import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { powerScenarioInputSchema } from "@deye/shared";
import * as power from "../power/service.ts";
import { TUYA_REGIONS } from "../tuya/client.ts";
import { member, orgParams, type Deps } from "./common.ts";

const tuyaId = z.string().regex(/^[A-Za-z0-9]{6,64}$/);
const code = z.string().regex(/^switch(_\d{1,2})?$/);
const scenarioParams = orgParams.extend({ id: z.uuid() });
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

  app.get("/api/orgs/:orgId/power-scenarios", async (req) => {
    const { orgId } = await member(deps, req, orgParams, "admin");
    return power.listScenarios(db, orgId);
  });
  app.post("/api/orgs/:orgId/power-scenarios", async (req) => {
    const { orgId } = await member(deps, req, orgParams, "admin");
    return power.createScenario(db, orgId, powerScenarioInputSchema.parse(req.body));
  });
  app.put("/api/orgs/:orgId/power-scenarios/:id", async (req) => {
    const { orgId, id } = await member(deps, req, scenarioParams, "admin");
    return power.updateScenario(db, orgId, id, powerScenarioInputSchema.parse(req.body));
  });
  app.patch("/api/orgs/:orgId/power-scenarios/:id", async (req) => {
    const { orgId, id } = await member(deps, req, scenarioParams, "admin");
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    return power.setScenarioEnabled(db, orgId, id, enabled);
  });
  app.delete("/api/orgs/:orgId/power-scenarios/:id", async (req, reply) => {
    const { orgId, id } = await member(deps, req, scenarioParams, "admin");
    await power.deleteScenario(db, orgId, id);
    return reply.code(204).send();
  });
}
