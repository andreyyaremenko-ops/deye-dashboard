/**
 * Розумні розетки (Tuya): підпис запитів, рішення правила і повний шлях кабінет -> правило -> такт
 * виконавця -> команда в «хмару». Підробна хмара сама перевіряє підпис кожного запиту, тож помилка
 * в підписі тут ламає тести, а не лише прод.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHash, createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { api, makeTestApp, signUp, type TestApp } from "./helpers.ts";
import { devices, powerRules } from "../src/db/schema.ts";
import { sign, signedUrl, switchesOf, TuyaClient, type TuyaCredentials } from "../src/tuya/client.ts";
import { decide, type RuleMemory, type RuleView } from "../src/power/engine.ts";
import { runPowerRules } from "../src/power/service.ts";

const ID = "testaccessid12345", SECRET = "testsecret0123456789abcdef";

describe("Tuya: підпис", () => {
  it("рядок підпису: метод, sha256 тіла, порожній рядок заголовків, шлях з відсортованим query", () => {
    const c: TuyaCredentials = { region: "eu", accessId: ID, accessSecret: SECRET };
    const url = signedUrl("/v1.0/token", { grant_type: 1 });
    expect(url).toBe("/v1.0/token?grant_type=1");
    expect(signedUrl("/x", { size: 50, last_row_key: "k" })).toBe("/x?last_row_key=k&size=50");
    const empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    const want = createHmac("sha256", SECRET).update(`${ID}tok1700000000000GET\n${empty}\n\n${url}`).digest("hex").toUpperCase();
    expect(sign(c, "1700000000000", "tok", "GET", url, "")).toBe(want);
  });

  it("перемикачі розетки — лише булеві switch*", () => {
    expect(switchesOf([{ code: "switch_1", value: true }, { code: "countdown_1", value: 0 }, { code: "switch_led", value: true }, { code: "switch", value: false }]))
      .toEqual([{ code: "switch_1", value: true }, { code: "switch", value: false }]);
  });
});

describe("Правило розетки: рішення", () => {
  const base: RuleView = { trigger: "grid_down", socBelow: null, delayS: 30, restore: true, state: "normal" };
  const off = { grid_v_l1: 0, bat_soc: 80 }, on = { grid_v_l1: 228, bat_soc: 80 };

  it("мережа зникла — вимкнути лише після delayS безперервно", () => {
    const mem: RuleMemory = { since: null };
    expect(decide(base, off, 0, 0, mem).kind).toBe("wait");
    expect(decide(base, off, 20_000, 20_000, mem).kind).toBe("wait");
    expect(decide(base, off, 30_000, 30_000, mem)).toEqual({ kind: "shed" });
  });

  it("короткий провал напруги скидає відлік", () => {
    const mem: RuleMemory = { since: null };
    decide(base, off, 0, 0, mem);
    decide(base, on, 10_000, 10_000, mem);
    expect(decide(base, off, 35_000, 35_000, mem).kind).toBe("wait");
  });

  it("застарілі дані чи інвертор без напруги мережі — нічого не робимо", () => {
    const mem: RuleMemory = { since: null };
    expect(decide(base, off, 0, 10 * 60_000, mem)).toMatchObject({ kind: "wait", reason: "немає свіжих даних інвертора" });
    expect(decide({ ...base, delayS: 0 }, { bat_soc: 50 }, 0, 0, mem).kind).toBe("wait");
  });

  it("мережа повернулась: увімкнути, а без restore — лише змінити стан", () => {
    const mem: RuleMemory = { since: null };
    expect(decide({ ...base, state: "shed", delayS: 0 }, on, 0, 0, mem)).toEqual({ kind: "restore", command: true });
    expect(decide({ ...base, state: "shed", delayS: 0, restore: false }, on, 0, 0, mem)).toEqual({ kind: "restore", command: false });
  });

  it("заряд: поріг і повернення лише після +5 %", () => {
    const r: RuleView = { ...base, trigger: "soc_below", socBelow: 30, delayS: 0 };
    const mem: RuleMemory = { since: null };
    expect(decide(r, { bat_soc: 29 }, 0, 0, mem)).toEqual({ kind: "shed" });
    expect(decide({ ...r, state: "shed" }, { bat_soc: 33 }, 0, 0, mem).kind).toBe("wait");
    expect(decide({ ...r, state: "shed" }, { bat_soc: 35 }, 0, 0, mem)).toEqual({ kind: "restore", command: true });
  });
});

/** Підробна хмара Tuya: перевіряє підпис, видає токен, список пристроїв і приймає команди. */
function fakeCloud() {
  const commands: { id: string; commands: unknown }[] = [];
  let tokens = 0;
  const call = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input));
    const h = init!.headers as Record<string, string>;
    const body = typeof init!.body === "string" ? init!.body : "";
    const path = decodeURI(u.pathname) + (u.search ? decodeURI(u.search) : "");
    const sha = createHash("sha256").update(body).digest("hex");
    const want = createHmac("sha256", SECRET).update(`${h.client_id}${h.access_token ?? ""}${h.t}${init!.method}\n${sha}\n\n${path}`).digest("hex").toUpperCase();
    const reply = (o: object) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
    if (h.client_id !== ID || h.sign !== want) return reply({ success: false, code: 1004, msg: "sign invalid" });
    if (u.pathname === "/v1.0/token") { tokens++; return reply({ success: true, result: { access_token: `tok${tokens}`, expire_time: 7200 } }); }
    if (h.access_token !== `tok${tokens}`) return reply({ success: false, code: 1010, msg: "token invalid" });
    if (u.pathname === "/v1.0/iot-01/associated-users/devices") return reply({ success: true, result: { has_more: false, devices: [
      { id: "bf1234567890abcdef", name: "Бойлер", online: true, category: "cz", status: [{ code: "switch_1", value: true }, { code: "cur_power", value: 0 }] },
      { id: "bf0000000000000001", name: "Датчик", online: true, category: "wsdcg", status: [{ code: "va_temperature", value: 21 }] },
    ] } });
    const m = u.pathname.match(/^\/v1\.0\/iot-03\/devices\/([^/]+)\/commands$/);
    if (m && init!.method === "POST") { commands.push({ id: m[1]!, ...(JSON.parse(body) as { commands: unknown }) }); return reply({ success: true, result: true }); }
    return reply({ success: false, code: 1108, msg: "uri path invalid" });
  }) as typeof fetch;
  return { call, commands };
}

describe("Розумні розетки: кабінет і виконавець", () => {
  let t: TestApp;
  const cloud = fakeCloud();
  const log = { info() {}, warn() {} };
  const make = (c: TuyaCredentials) => new TuyaClient(c, cloud.call);
  let owner: ReturnType<typeof api>, staff: ReturnType<typeof api>, orgId: string;
  const DEV = "a1b2c3d4e5f6";

  beforeAll(async () => {
    t = await makeTestApp({ tuya: make });
    const o = await signUp(t.app, "owner@power.test"); owner = api(t.app, o.cookie);
    const s = await signUp(t.app, "staff@power.test"); staff = api(t.app, s.cookie);
    orgId = (await owner.post("/api/orgs", { name: "Кавʼярня" })).json().id;
    const inv = (await owner.post(`/api/orgs/${orgId}/invites`, {})).json();
    await staff.post(`/api/invites/${inv.token}/accept`);
    await t.db.insert(devices).values({ id: DEV, secretHash: "none", claimCodeHash: "x", orgId, hw: "stick", name: "Інвертор" });
  });
  afterAll(async () => { await t.close(); });

  it("хибний секрет не зберігається; правильний — зберігається і показує розетки", async () => {
    const bad = await owner.put(`/api/orgs/${orgId}/tuya`, { region: "eu", accessId: ID, accessSecret: "wrong-secret-123" });
    expect(bad.statusCode).toBe(400);
    expect((await owner.get(`/api/orgs/${orgId}/tuya`)).json()).toBeNull();

    const ok = await owner.put(`/api/orgs/${orgId}/tuya`, { region: "eu", accessId: ID, accessSecret: SECRET });
    expect(ok.json()).toEqual({ devices: 2, switches: 1 });
    const st = (await owner.get(`/api/orgs/${orgId}/tuya`)).json();
    expect(st).toMatchObject({ region: "eu", accessId: ID, secretHint: "…cdef" });
    expect(JSON.stringify(st)).not.toContain(SECRET);

    const list = (await owner.get(`/api/orgs/${orgId}/tuya/devices`)).json().devices;
    expect(list[0]).toMatchObject({ name: "Бойлер", switches: [{ code: "switch_1", value: true }] });
  });

  it("ручне перемикання доходить до хмари", async () => {
    const r = await owner.post(`/api/orgs/${orgId}/tuya/devices/bf1234567890abcdef/switch`, { code: "switch_1", value: false });
    expect(r.statusCode).toBe(200);
    expect(cloud.commands.at(-1)).toEqual({ id: "bf1234567890abcdef", commands: [{ code: "switch_1", value: false }] });
  });

  it("правило: чужий інвертор не можна; staff не бачить розеток", async () => {
    const r = await owner.post(`/api/orgs/${orgId}/power-rules`, { deviceId: "ffffffffffff", tuyaDeviceId: "bf1234567890abcdef", trigger: "grid_down" });
    expect(r.statusCode).toBe(400);
    expect((await staff.get(`/api/orgs/${orgId}/tuya/devices`)).statusCode).toBe(403);
  });

  it("зникла мережа -> вимкнули після затримки; зʼявилась -> увімкнули", async () => {
    const rule = (await owner.post(`/api/orgs/${orgId}/power-rules`, {
      deviceId: DEV, tuyaDeviceId: "bf1234567890abcdef", tuyaName: "Бойлер", trigger: "grid_down", delayS: 30,
    })).json();
    expect(rule).toMatchObject({ state: "normal", code: "switch_1", restore: true });
    const before = cloud.commands.length;
    const T0 = Date.now();
    const at = (ms: number, m: Record<string, number>) => t.store.set({ deviceId: DEV, updatedAt: new Date(T0 + ms).toISOString(), metrics: m });

    await at(0, { grid_v_l1: 0, bat_soc: 70 });
    expect(await runPowerRules(t.db, t.store, log, T0, make)).toBe(0);
    await at(31_000, { grid_v_l1: 0, bat_soc: 70 });
    expect(await runPowerRules(t.db, t.store, log, T0 + 31_000, make)).toBe(1);
    expect(cloud.commands.at(-1)).toEqual({ id: "bf1234567890abcdef", commands: [{ code: "switch_1", value: false }] });
    const [r1] = await t.db.select().from(powerRules).where(eq(powerRules.id, rule.id));
    expect(r1!.state).toBe("shed");

    await at(40_000, { grid_v_l1: 229, bat_soc: 70 });
    await runPowerRules(t.db, t.store, log, T0 + 40_000, make);
    await at(71_000, { grid_v_l1: 229, bat_soc: 70 });
    expect(await runPowerRules(t.db, t.store, log, T0 + 71_000, make)).toBe(1);
    expect(cloud.commands.at(-1)).toEqual({ id: "bf1234567890abcdef", commands: [{ code: "switch_1", value: true }] });
    expect(cloud.commands.length - before).toBe(2);
    const list = (await owner.get(`/api/orgs/${orgId}/power-rules`)).json();
    expect(list[0]).toMatchObject({ state: "normal", lastError: null });
  });

  it("інвертор відвʼязали від організації — правило мовчить", async () => {
    await t.db.update(devices).set({ orgId: null }).where(eq(devices.id, DEV));
    const T0 = Date.now() + 10 * 60_000;
    await t.store.set({ deviceId: DEV, updatedAt: new Date(T0).toISOString(), metrics: { grid_v_l1: 0 } });
    await runPowerRules(t.db, t.store, log, T0, make);
    expect(await runPowerRules(t.db, t.store, log, T0 + 60_000, make)).toBe(0);
    await t.db.update(devices).set({ orgId }).where(eq(devices.id, DEV));
  });
});
