/**
 * Підключення Felicity скриптом: одноразова команда з кабінету -> скрипт -> прив'язка за серійником ->
 * статус. Права (лише адмін), строк дії, ліміт тарифу і чужі модулі.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq } from "drizzle-orm";
import { api, makeTestApp, signUp, type TestApp } from "./helpers.ts";
import { devices, enrollTokens } from "../src/db/schema.ts";
import { felicityDeviceId } from "../src/felicity/payload.ts";

const SN = "I099999000000000001", SN2 = "I099999000000000002";

describe("Felicity: підключення скриптом", () => {
  let t: TestApp, owner: ReturnType<typeof api>, staff: ReturnType<typeof api>, orgId: string, token: string;
  const enroll = (tok: string, wifiSN: string) => t.app.inject({ method: "POST", url: "/api/public/felicity/enroll", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" }, payload: { wifiSN } });

  beforeAll(async () => {
    t = await makeTestApp();
    const o = await signUp(t.app, "owner@fel.test"); owner = api(t.app, o.cookie);
    const s = await signUp(t.app, "staff@fel.test"); staff = api(t.app, s.cookie);
    orgId = (await owner.post("/api/orgs", { name: "Кавʼярня" })).json().id;
    const inv = (await owner.post(`/api/orgs/${orgId}/invites`, {})).json();
    await staff.post(`/api/invites/${inv.token}/accept`);
  });
  afterAll(async () => { await t.close(); });

  it("команду бере лише адмін; скрипт містить токен і адресу сервера, у БД — лише хеш", async () => {
    expect((await staff.post(`/api/orgs/${orgId}/felicity/setup`)).statusCode).toBe(403);
    const r = (await owner.post(`/api/orgs/${orgId}/felicity/setup`)).json();
    expect(r.command).toMatch(/^irm http:\/\/localhost:5173\/api\/public\/felicity\/setup\/[A-Za-z0-9_-]{32} \| iex$/);
    expect(r.server).toBe("localhost:18883");
    token = r.url.split("/").at(-1);
    const rows = await t.db.select().from(enrollTokens);
    expect(JSON.stringify(rows)).not.toContain(token);
    const s = await t.app.inject({ method: "GET", url: `/api/public/felicity/setup/${token}` });
    expect(s.statusCode).toBe(200);
    expect(s.headers["content-type"]).toContain("text/plain");
    expect(s.body).toContain(`$Token = '${token}'`);
    expect(s.body).toContain("$SrvHost = 'localhost'; $SrvPort = 18883");
    expect(s.body).toContain("traceCMD::set srv $SrvHost $SrvPort");
    const bad = await t.app.inject({ method: "GET", url: `/api/public/felicity/setup/${"x".repeat(32)}` });
    expect(bad.statusCode).toBe(401);
    expect(bad.body).toMatch(/^Write-Host '.*' -ForegroundColor Red/);
  });

  it("скрипт повернення — без токена, на хмару Felicity", async () => {
    const s = await t.app.inject({ method: "GET", url: "/api/public/felicity/restore" });
    expect(s.body).toContain("$SrvHost = 'mq.felicitysolar.com'; $SrvPort = 8883");
    expect(s.body).toContain("$Restore = $true");
  });

  it("прив'язка за серійником; повтор — той самий пристрій; другий модуль — ліміт Free", async () => {
    expect((await enroll("x".repeat(32), SN)).statusCode).toBe(401);
    expect((await enroll(token, "rubbish")).statusCode).toBe(400);
    const r = await enroll(token, SN);
    expect(r.json()).toEqual({ deviceId: felicityDeviceId(SN), name: "Felicity 000001" });
    const [d] = await t.db.select().from(devices).where(eq(devices.id, felicityDeviceId(SN)));
    expect(d).toMatchObject({ orgId, hw: "felicity" });
    expect((await enroll(token, SN)).statusCode).toBe(200);
    const lim = await enroll(token, SN2);
    expect(lim.statusCode).toBe(409);
    expect(lim.json().error).toBe("plan_limit");
  });

  it("статус: connected лише після виходу на звʼязок пізніше за since; чужий токен — 401", async () => {
    const id = felicityDeviceId(SN);
    const since = new Date(Date.now() - 1000).toISOString();
    const st = () => t.app.inject({ method: "GET", url: `/api/public/felicity/enroll/${id}?since=${encodeURIComponent(since)}`, headers: { authorization: `Bearer ${token}` } });
    expect((await st()).json().connected).toBe(false);
    await t.db.update(devices).set({ online: true, lastSeenAt: new Date() }).where(eq(devices.id, id));
    expect((await st()).json()).toMatchObject({ connected: true, name: "Felicity 000001" });
    expect((await t.app.inject({ method: "GET", url: `/api/public/felicity/enroll/${id}?since=${encodeURIComponent(since)}`, headers: { authorization: "Bearer " + "y".repeat(32) } })).statusCode).toBe(401);
  });

  it("модуль іншої організації не забрати; прострочений токен — 401", async () => {
    const o2 = await signUp(t.app, "other@fel.test"); const other = api(t.app, o2.cookie);
    const org2 = (await other.post("/api/orgs", { name: "Інший" })).json().id;
    const tok2 = (await other.post(`/api/orgs/${org2}/felicity/setup`)).json().url.split("/").at(-1);
    const r = await enroll(tok2, SN);
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe("already_claimed");
    await t.db.update(enrollTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(enrollTokens.orgId, org2));
    expect((await enroll(tok2, SN2)).statusCode).toBe(401);
  });

  it("токен у шляху скрипта не потрапляє в журнал запитів", async () => {
    const { redactNotifyUrl } = await import("../src/routes/notify.ts");
    expect(redactNotifyUrl(`/api/public/felicity/setup/${token}`)).toBe("/api/public/felicity/setup/***");
  });
});
