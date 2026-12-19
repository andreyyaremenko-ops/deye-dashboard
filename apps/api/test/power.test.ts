/**
 * Розумні розетки (Tuya): підпис запитів, рішення сценарію і повний шлях кабінет -> сценарій -> такт
 * виконавця -> команда в «хмару». Підробна хмара сама перевіряє підпис кожного запиту, тож помилка
 * в підписі тут ламає тести, а не лише прод.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHash, createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { api, makeTestApp, signUp, type TestApp } from "./helpers.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { PowerCondition } from "@deye/shared";
import { devices, powerScenarios } from "../src/db/schema.ts";
import { meterOf, scalesOf, sign, signedUrl, switchesOf, TuyaClient, type TuyaCredentials } from "../src/tuya/client.ts";
import { decideScenario, evalCondition, kyivClock, type EvalContext, type ScenarioMemory } from "../src/power/engine.ts";
import { runPowerScenarios } from "../src/power/service.ts";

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


/** 2026-12-21 — понеділок; 10:00 за Києвом (UTC+2) = 08:00 UTC. */
const MON_10 = Date.UTC(2026, 11, 21, 8, 0);
const ctx = (metrics: Record<string, number> | null, now = MON_10, alert: boolean | null = null): EvalContext => ({ metrics, now, alert: () => alert });

describe("Сценарій: умови", () => {
  it("київський годинник", () => {
    expect(kyivClock(MON_10)).toEqual({ min: 600, day: 1 });
    expect(kyivClock(Date.UTC(2026, 11, 20, 22, 30)).day).toBe(1);        // нд 22:30 UTC = пн 00:30 Київ
  });

  it("мережа, заряд, сонце, споживання — з гістерезисом лише для активного", () => {
    const m = { grid_v_l1: 0, bat_soc: 92, pv_w: 2100, load_w: 400 };
    expect(evalCondition({ t: "grid", down: true }, ctx(m), false)).toBe(true);
    expect(evalCondition({ t: "grid", down: false }, ctx(m), false)).toBe(false);
    expect(evalCondition({ t: "grid", down: true }, ctx({ bat_soc: 50 }), false)).toBeNull();
    expect(evalCondition({ t: "soc", op: "gt", v: 90 }, ctx(m), false)).toBe(true);
    expect(evalCondition({ t: "pv", op: "gt", v: 2000 }, ctx({ pv_w: 1950 }), false)).toBe(false);
    expect(evalCondition({ t: "pv", op: "gt", v: 2000 }, ctx({ pv_w: 1950 }), true)).toBe(true);     // 2000 − 200
    expect(evalCondition({ t: "pv", op: "gt", v: 2000 }, ctx({ pv_w: 1750 }), true)).toBe(false);
    expect(evalCondition({ t: "soc", op: "lt", v: 30 }, ctx({ bat_soc: 33 }), true)).toBe(true);    // 30 + 5
    expect(evalCondition({ t: "load", op: "gt", v: 3000 }, ctx(null), false)).toBeNull();
  });

  it("час: звичайний проміжок, через північ і дні тижня", () => {
    const day: PowerCondition = { t: "time", from: "09:00", to: "18:00", days: [] };
    expect(evalCondition(day, ctx(null), false)).toBe(true);
    expect(evalCondition({ ...day, days: [6, 7] }, ctx(null), false)).toBe(false);
    const night: PowerCondition = { t: "time", from: "23:00", to: "07:00", days: [7] };
    // пн 00:30 за Києвом — ще ніч, що почалась у неділю
    expect(evalCondition(night, ctx(null, Date.UTC(2026, 11, 20, 22, 30)), false)).toBe(true);
    expect(evalCondition(night, ctx(null), false)).toBe(false);
  });

  it("тривога: невідомо — null", () => {
    const a: PowerCondition = { t: "alert", oblast: "Київська область", regionId: null, regionName: null };
    expect(evalCondition(a, ctx(null, MON_10, true), false)).toBe(true);
    expect(evalCondition(a, ctx(null, MON_10, null), false)).toBeNull();
  });
});

describe("Tuya: виміри", () => {
  it("масштаб і одиниці — зі специфікації кожного пристрою", () => {
    const spec = (o: Record<string, object>) => ({ status: Object.entries(o).map(([code, v]) => ({ code, values: JSON.stringify(v) })) });
    const relay = scalesOf(spec({ cur_power: { unit: "W", scale: 1 }, cur_voltage: { unit: "V", scale: 1 }, cur_current: { unit: "mA", scale: 0 }, add_ele: { scale: 3 } }));
    expect(meterOf([{ code: "cur_power", value: 7536 }, { code: "cur_voltage", value: 1795 }, { code: "cur_current", value: 4100 }, { code: "add_ele", value: 121 }], relay))
      .toEqual({ powerW: 753.6, voltageV: 179.5, currentA: 4.1 });
    const plug = scalesOf(spec({ cur_power: { unit: "W", scale: 2 }, cur_voltage: { unit: "V", scale: 2 }, cur_current: { unit: "A", scale: 3 } }));
    expect(meterOf([{ code: "cur_power", value: 296276 }, { code: "cur_voltage", value: 18530 }, { code: "cur_current", value: 16055 }], plug))
      .toEqual({ powerW: 2962.76, voltageV: 185.3, currentA: 16.055 });
    const ev = scalesOf(spec({ power_total: { unit: "kW", scale: 3 }, forward_energy_total: { unit: "kW·h", scale: 2 } }));
    expect(meterOf([{ code: "power_total", value: 7200 }, { code: "forward_energy_total", value: 49545 }], ev)).toEqual({ powerW: 7200, energyKwh: 495.45 });
    expect(meterOf([{ code: "cur_power", value: 100 }], {})).toBeUndefined();      // без специфікації не вгадуємо
  });

  it("малий поріг «більше»: активний сценарій усе одно колись минає", () => {
    const c: PowerCondition = { t: "plug", tuyaDeviceId: "bf1234567890abcdef", name: "", op: "gt", v: 10 };
    const at = (w: number | null) => evalCondition(c, { ...ctx(null), plug: () => w }, true);
    expect([at(8), at(0), at(null)]).toEqual([true, false, null]);
    expect(evalCondition({ t: "pv", op: "gt", v: 50 }, ctx({ pv_w: 0 }), true)).toBe(false);
  });
});

describe("Сценарій: рішення", () => {
  const surplus: PowerCondition[] = [{ t: "pv", op: "gt", v: 2000 }, { t: "soc", op: "gt", v: 90 }];

  it("усі умови разом і delayS безперервно -> активувати; хмарка скидає відлік", () => {
    const mem: ScenarioMemory = { since: null };
    const s = { conditions: surplus, delayS: 60, state: "idle" as const };
    expect(decideScenario(s, ctx({ pv_w: 2500, bat_soc: 95 }, 0), mem).kind).toBe("wait");
    expect(decideScenario(s, ctx({ pv_w: 1500, bat_soc: 95 }, 30_000), mem).kind).toBe("wait");
    expect(decideScenario(s, ctx({ pv_w: 2500, bat_soc: 95 }, 61_000), mem).kind).toBe("wait");
    expect(decideScenario(s, ctx({ pv_w: 2500, bat_soc: 95 }, 121_000), mem)).toEqual({ kind: "activate" });
  });

  it("немає даних — нічого не міняємо; одна точно хибна умова — деактивуємо", () => {
    const mem: ScenarioMemory = { since: null };
    const s = { conditions: [{ t: "grid", down: true }, { t: "time", from: "08:00", to: "09:00", days: [] }] as PowerCondition[], delayS: 0, state: "active" as const };
    expect(decideScenario({ ...s, conditions: [s.conditions[0]!] }, ctx(null), mem).kind).toBe("wait");
    expect(decideScenario(s, ctx(null), mem)).toEqual({ kind: "deactivate" });          // 10:00 — поза проміжком
  });
});

function fakeCloud() {
  const commands: { id: string; commands: unknown }[] = [];
  const state = { power: 0, on: true, online: true, lists: 0, specs: 0 };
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
    if (u.pathname === "/v1.0/iot-03/devices/bf1234567890abcdef/specification") { state.specs++; return reply({ success: true, result: { status: [{ code: "cur_power", values: JSON.stringify({ unit: "W", scale: 1 }) }] } }); }
    if (u.pathname === "/v1.0/iot-01/associated-users/devices" && ++state.lists) return reply({ success: true, result: { has_more: false, devices: [
      { id: "bf1234567890abcdef", name: "Бойлер", online: state.online, category: "cz", status: [{ code: "switch_1", value: state.on }, { code: "cur_power", value: state.power }] },
      { id: "bf0000000000000001", name: "Датчик", online: true, category: "wsdcg", status: [{ code: "va_temperature", value: 21 }] },
    ] } });
    const m = u.pathname.match(/^\/v1\.0\/iot-03\/devices\/([^/]+)\/commands$/);
    if (m && init!.method === "POST") { commands.push({ id: m[1]!, ...(JSON.parse(body) as { commands: unknown }) }); return reply({ success: true, result: true }); }
    return reply({ success: false, code: 1108, msg: "uri path invalid" });
  }) as typeof fetch;
  return { call, commands, state };
}


describe("Розумні розетки: кабінет і виконавець", () => {
  let t: TestApp;
  const cloud = fakeCloud();
  const log = { info() {}, warn() {} };
  const make = (c: TuyaCredentials) => new TuyaClient(c, cloud.call);
  let owner: ReturnType<typeof api>, staff: ReturnType<typeof api>, orgId: string;
  const DEV = "a1b2c3d4e5f6", BOILER = "bf1234567890abcdef";
  const target = { tuyaDeviceId: BOILER, code: "switch_1", name: "Бойлер" };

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
    const r = await owner.post(`/api/orgs/${orgId}/tuya/devices/${BOILER}/switch`, { code: "switch_1", value: false });
    expect(r.statusCode).toBe(200);
    expect(cloud.commands.at(-1)).toEqual({ id: BOILER, commands: [{ code: "switch_1", value: false }] });
  });

  it("сценарій: енергетичні умови без інвертора чи з чужим — 400; лише час — без інвертора можна; staff — 403", async () => {
    const base = { name: "x", targets: [target], turnOn: false };
    expect((await owner.post(`/api/orgs/${orgId}/power-scenarios`, { ...base, conditions: [{ t: "grid", down: true }] })).statusCode).toBe(400);
    expect((await owner.post(`/api/orgs/${orgId}/power-scenarios`, { ...base, deviceId: "ffffffffffff", conditions: [{ t: "grid", down: true }] })).statusCode).toBe(400);
    const timeOnly = await owner.post(`/api/orgs/${orgId}/power-scenarios`, { ...base, deviceId: DEV, conditions: [{ t: "time", from: "23:00", to: "06:00" }] });
    expect(timeOnly.json()).toMatchObject({ deviceId: null, state: "idle", conditions: [{ t: "time", days: [] }] });
    await owner.del(`/api/orgs/${orgId}/power-scenarios/${timeOnly.json().id}`);
    expect((await staff.get(`/api/orgs/${orgId}/power-scenarios`)).statusCode).toBe(403);
  });

  it("надлишок сонця -> увімкнути бойлер; минулось -> вимкнути", async () => {
    const sc = (await owner.post(`/api/orgs/${orgId}/power-scenarios`, {
      name: "Сонце в бойлер", deviceId: DEV, conditions: [{ t: "pv", op: "gt", v: 2000 }, { t: "soc", op: "gt", v: 90 }],
      targets: [target], turnOn: true, delayS: 30,
    })).json();
    const before = cloud.commands.length;
    const T0 = Date.now();
    const at = (ms: number, m: Record<string, number>) => t.store.set({ deviceId: DEV, updatedAt: new Date(T0 + ms).toISOString(), metrics: m });
    const tick = (ms: number) => runPowerScenarios(t.db, t.store, log, { now: T0 + ms, make });

    await at(0, { pv_w: 2600, bat_soc: 95 });
    expect(await tick(0)).toBe(0);
    await at(31_000, { pv_w: 2600, bat_soc: 95 });
    expect(await tick(31_000)).toBe(1);
    expect(cloud.commands.at(-1)).toEqual({ id: BOILER, commands: [{ code: "switch_1", value: true }] });
    // хмарка в межах гістерезису (2000 − 200) — тримаємо
    await at(40_000, { pv_w: 1900, bat_soc: 93 });
    expect(await tick(40_000)).toBe(0);
    await at(50_000, { pv_w: 600, bat_soc: 93 });
    await tick(50_000);
    await at(81_000, { pv_w: 600, bat_soc: 93 });
    expect(await tick(81_000)).toBe(1);
    expect(cloud.commands.at(-1)).toEqual({ id: BOILER, commands: [{ code: "switch_1", value: false }] });
    expect(cloud.commands.length - before).toBe(2);
    const [row] = await t.db.select().from(powerScenarios).where(eq(powerScenarios.id, sc.id));
    expect(row).toMatchObject({ state: "idle", lastError: null });
    await owner.del(`/api/orgs/${orgId}/power-scenarios/${sc.id}`);
  });

  it("тривога без інвертора: розетки перемикаються за стрічкою; невідома стрічка — нічого", async () => {
    const sc = (await owner.post(`/api/orgs/${orgId}/power-scenarios`, {
      name: "Тривога", conditions: [{ t: "alert", oblast: "Київська область" }], targets: [target], turnOn: false, delayS: 0,
    })).json();
    const T0 = Date.now();
    expect(await runPowerScenarios(t.db, t.store, log, { now: T0, make, alert: async () => null })).toBe(0);
    let seen: unknown = null;
    expect(await runPowerScenarios(t.db, t.store, log, { now: T0 + 1000, make, alert: async (c) => { seen = c; return true; } })).toBe(1);
    expect(seen).toMatchObject({ oblast: "Київська область", regionId: null });
    expect(cloud.commands.at(-1)).toEqual({ id: BOILER, commands: [{ code: "switch_1", value: false }] });
    await owner.patch(`/api/orgs/${orgId}/power-scenarios/${sc.id}`, { enabled: false });
    const [row] = await t.db.select().from(powerScenarios).where(eq(powerScenarios.id, sc.id));
    expect(row).toMatchObject({ enabled: false, state: "idle" });
    await owner.del(`/api/orgs/${orgId}/power-scenarios/${sc.id}`);
  });

  it("потужність розетки: масштаб зі специфікації, підтвердження свіжим заміром, економія запитів", async () => {
    const OTHER = { tuyaDeviceId: "bf9999999999999999", code: "switch_1", name: "Зарядка" };
    const cond = { t: "plug", tuyaDeviceId: BOILER, name: "Бойлер", op: "gt", v: 1000 };
    // та сама розетка + зворотна дія = нескінченне клацання
    const loop = await owner.post(`/api/orgs/${orgId}/power-scenarios`, { name: "x", conditions: [cond], targets: [target], turnOn: false });
    expect(loop.json().error).toBe("power_loop");
    const sc = (await owner.post(`/api/orgs/${orgId}/power-scenarios`, { name: "Бойлер гріє", conditions: [cond], targets: [OTHER], turnOn: false, delayS: 30 })).json();
    const T0 = Date.now() + 3600_000;
    const tick = (s: number) => runPowerScenarios(t.db, t.store, log, { now: T0 + s * 1000, make });

    cloud.state.power = 5000;                          // 500 Вт
    const lists = cloud.state.lists;
    for (let s = 0; s < 120; s += 10) expect(await tick(s)).toBe(0);
    expect(cloud.state.lists - lists).toBe(1);         // один запит на 2 хв
    cloud.state.power = 20000;                         // сплеск 2 кВт, що минув до підтвердження
    expect(await tick(120)).toBe(0);
    cloud.state.power = 5000;
    for (let s = 130; s <= 160; s += 10) expect(await tick(s)).toBe(0);
    cloud.state.power = 20000;                         // тепер справді гріє
    let sent = 0;
    for (let s = 170; s <= 340; s += 10) sent += await tick(s);
    expect(sent).toBe(1);
    expect(cloud.commands.at(-1)).toEqual({ id: OTHER.tuyaDeviceId, commands: [{ code: "switch_1", value: false }] });
    cloud.state.online = false;                        // без звʼязку — нічого не міняємо
    for (let s = 350; s <= 700; s += 10) expect(await tick(s)).toBe(0);
    cloud.state.online = true; cloud.state.on = false; // вимкнули: старий замір не рахується
    sent = 0;
    for (let s = 710; s <= 900; s += 10) sent += await tick(s);
    expect(sent).toBe(1);
    expect(cloud.commands.at(-1)).toEqual({ id: OTHER.tuyaDeviceId, commands: [{ code: "switch_1", value: true }] });
    expect(cloud.state.specs).toBe(1);
    cloud.state.on = true;
    await owner.del(`/api/orgs/${orgId}/power-scenarios/${sc.id}`);
  });

  it("інвертор відвʼязали від організації — енергетичний сценарій мовчить", async () => {
    await owner.post(`/api/orgs/${orgId}/power-scenarios`, { name: "x", deviceId: DEV, conditions: [{ t: "grid", down: true }], targets: [target], turnOn: false, delayS: 0 });
    await t.db.update(devices).set({ orgId: null }).where(eq(devices.id, DEV));
    const T0 = Date.now() + 10 * 60_000;
    await t.store.set({ deviceId: DEV, updatedAt: new Date(T0).toISOString(), metrics: { grid_v_l1: 0 } });
    expect(await runPowerScenarios(t.db, t.store, log, { now: T0, make })).toBe(0);
    await t.db.update(devices).set({ orgId }).where(eq(devices.id, DEV));
  });
});

describe("Міграція 0025: правила стають сценаріями", () => {
  it("правило «зникла мережа» в стані shed -> активний сценарій із тією самою розеткою", async () => {
    const pg = new PGlite();
    const dir = join(import.meta.dirname, "../drizzle");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql") && !f.includes("timescale")).sort();
    const run = async (f: string) => { for (const st of readFileSync(join(dir, f), "utf8").split("--> statement-breakpoint")) if (st.trim()) await pg.exec(st); };
    for (const f of files.filter((f) => f < "0025")) await run(f);
    await pg.exec(`insert into plans (id, name, limits) values ('free', 'Free', '{}') on conflict do nothing`);
    const org = (await pg.query<{ id: string }>(`insert into organizations (name) values ('О') returning id`)).rows[0]!.id;
    await pg.exec(`insert into devices (id, secret_hash, claim_code_hash, org_id) values ('dev000000001', 'x', 'x', '${org}')`);
    await pg.exec(`insert into power_rules (org_id, device_id, tuya_device_id, tuya_name, code, trigger, delay_s, restore, state)
      values ('${org}', 'dev000000001', 'bf007e0000000000aa', 'бойлер офіс', 'switch_1', 'grid_down', 30, true, 'shed')`);
    await run(files.find((f) => f.startsWith("0025"))!);
    const r = (await pg.query<Record<string, unknown>>(`select name, device_id, conditions, targets, turn_on, revert, delay_s, state from power_scenarios`)).rows;
    expect(r).toEqual([{ name: "бойлер офіс: зникла мережа", device_id: "dev000000001", conditions: [{ t: "grid", down: true }],
      targets: [{ tuyaDeviceId: "bf007e0000000000aa", code: "switch_1", name: "бойлер офіс" }], turn_on: false, revert: true, delay_s: 30, state: "active" }]);
    await pg.close();
  });
});
