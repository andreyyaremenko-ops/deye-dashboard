/**
 * Розумні розетки: налаштування хмари Tuya на організацію, список розеток, правила і виконавець.
 *
 * Виконавець (`runPowerScenarios`) — один такт раз на 10 с у процесі API: бере свіжий стан інвертора зі
 * StateStore і тривогу зі стрічки, вирішує (engine.ts) і шле команди в Tuya. Стан сценарію (idle/active)
 * — у БД, тож перезапуск API не «забуває», що розетки перемкнули ми. Невдала команда не міняє стан і
 * повторюється не частіше раз на хвилину. Два сценарії на одній розетці не узгоджуються — діє останній.
 */
import { and, eq } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { needsInverter, selfLoop, type PowerCondition, type PowerScenarioInput } from "@deye/shared";
import { devices, powerScenarios, tuyaAccounts } from "../db/schema.ts";
import { badRequest, notFound } from "../lib/errors.ts";
import type { StateStore } from "../state/store.ts";
import { isTuyaRegion, TuyaClient, TuyaError, type TuyaCredentials, type TuyaDevice } from "../tuya/client.ts";
import { decideScenario, evalCondition, STALE_MS, type EvalContext, type ScenarioMemory, type ScenarioState } from "./engine.ts";

type Db = PgDatabase<any, any, any>;
export type TuyaFactory = (c: TuyaCredentials) => TuyaClient;

const RETRY_MS = 60_000;

/** Клієнти з токенами — на процес; ключ включає секрет, тож нові ключі одразу дають нового клієнта. */
const clients = new Map<string, TuyaClient>();
export function clientFor(c: TuyaCredentials, make: TuyaFactory = (x) => new TuyaClient(x)): TuyaClient {
  const k = `${c.region}|${c.accessId}|${c.accessSecret}`;
  let cl = clients.get(k);
  if (!cl) { cl = make(c); clients.set(k, cl); }
  return cl;
}

/**
 * Останній список пристроїв на клієнта — джерело потужності розеток для сценаріїв. Безкоштовний проєкт
 * Tuya має місячну квоту запитів, тому без потреби не частіше раз на 2 хв (один запит на весь акаунт);
 * частіше — лише поки сценарій підтверджує зміну (див. runPowerScenarios).
 */
const PLUG_POLL_MS = 120_000, PLUG_CONFIRM_MS = 20_000;
const snapshots = new WeakMap<TuyaClient, { at: number; devices: TuyaDevice[] | null }>();

async function plugPower(cl: TuyaClient, now: number, maxAgeMs: number): Promise<(id: string) => number | null> {
  let s = snapshots.get(cl);
  const maxAge = s && !s.devices ? RETRY_MS : maxAgeMs;      // після збою — пауза
  if (!s || now - s.at >= maxAge) {
    s = { at: now, devices: await cl.listDevices().catch(() => null) };
    snapshots.set(cl, s);
  }
  return (id) => {
    const d = s.devices?.find((x) => x.id === id);
    if (!d?.online || d.meter?.powerW === undefined) return null;
    // вимкнена розетка нічого не бере, хоч у хмарі ще може лежати останній вимір
    return d.switches.length && d.switches.every((x) => !x.value) ? 0 : d.meter.powerW;
  };
}

const tuyaHttp = (e: unknown) => {
  if (!(e instanceof TuyaError)) return e;
  const hint = e.code === "1004" ? " (перевірте Access Secret)" : e.code === "2009" || e.code === "1106" ? " (проєкт без потрібних API чи прав)" : e.code === "28841105" ? " (не той регіон дата-центру)" : "";
  return badRequest(`Tuya: ${e.message}${hint}`, `tuya_${e.code}`);
};

async function credOf(db: Db, orgId: string): Promise<TuyaCredentials | null> {
  const [row] = await db.select().from(tuyaAccounts).where(eq(tuyaAccounts.orgId, orgId));
  if (!row || !isTuyaRegion(row.region)) return null;
  return { region: row.region, accessId: row.accessId, accessSecret: row.accessSecret };
}

export async function getSettings(db: Db, orgId: string) {
  const [row] = await db.select().from(tuyaAccounts).where(eq(tuyaAccounts.orgId, orgId));
  if (!row) return null;
  return { region: row.region, accessId: row.accessId, secretHint: `…${row.accessSecret.slice(-4)}`, updatedAt: row.updatedAt };
}

/** Зберегти лише після вдалого запиту списку пристроїв — інакше помилку власник побачив би аж під час відключення. */
export async function saveSettings(db: Db, orgId: string, input: { region: string; accessId: string; accessSecret: string }, make?: TuyaFactory) {
  if (!isTuyaRegion(input.region)) throw badRequest("Невідомий регіон Tuya", "tuya_region");
  const cred: TuyaCredentials = { region: input.region, accessId: input.accessId.trim(), accessSecret: input.accessSecret.trim() };
  let list: TuyaDevice[];
  try { list = await clientFor(cred, make).listDevices(); } catch (e) { throw tuyaHttp(e); }
  await db.insert(tuyaAccounts).values({ orgId, ...cred })
    .onConflictDoUpdate({ target: tuyaAccounts.orgId, set: { ...cred, updatedAt: new Date() } });
  return { devices: list.length, switches: list.filter((d) => d.switches.length).length };
}

export async function deleteSettings(db: Db, orgId: string) {
  await db.delete(tuyaAccounts).where(eq(tuyaAccounts.orgId, orgId));
}

async function clientOf(db: Db, orgId: string, make?: TuyaFactory) {
  const c = await credOf(db, orgId);
  if (!c) throw notFound("Хмару Tuya не підключено");
  return clientFor(c, make);
}

export async function listDevices(db: Db, orgId: string, make?: TuyaFactory) {
  const cl = await clientOf(db, orgId, make);
  try {
    const list = await cl.listDevices();
    snapshots.set(cl, { at: Date.now(), devices: list });
    return list;
  } catch (e) { throw tuyaHttp(e); }
}

export async function setSwitch(db: Db, orgId: string, tuyaId: string, code: string, value: boolean, make?: TuyaFactory) {
  const cl = await clientOf(db, orgId, make);
  try { await cl.setSwitch(tuyaId, code, value); snapshots.delete(cl); } catch (e) { throw tuyaHttp(e); }
}

async function ownDevice(db: Db, orgId: string, deviceId: string) {
  const [d] = await db.select({ id: devices.id }).from(devices).where(and(eq(devices.id, deviceId), eq(devices.orgId, orgId)));
  if (!d) throw badRequest("Інвертор не належить організації", "power_device");
}

async function checkInput(db: Db, orgId: string, s: PowerScenarioInput) {
  if (selfLoop(s)) throw badRequest("Умова на потужність тієї ж розетки, яку перемикає сценарій: приберіть «потім назад», інакше вона клацатиме без кінця", "power_loop");
  if (needsInverter(s.conditions)) {
    if (!s.deviceId) throw badRequest("Для умов про мережу, заряд, сонце чи споживання оберіть інвертор", "power_device");
    await ownDevice(db, orgId, s.deviceId);
  }
}

export async function listScenarios(db: Db, orgId: string) {
  return db.select().from(powerScenarios).where(eq(powerScenarios.orgId, orgId)).orderBy(powerScenarios.createdAt);
}

export async function createScenario(db: Db, orgId: string, s: PowerScenarioInput) {
  await checkInput(db, orgId, s);
  const [row] = await db.insert(powerScenarios).values({
    ...s, orgId, deviceId: needsInverter(s.conditions) ? s.deviceId : null,
  }).returning();
  return row!;
}

/** Повна заміна вмісту; стан скидаємо в idle, лише якщо сценарій вимкнули (розетки лишаються як є). */
export async function updateScenario(db: Db, orgId: string, id: string, s: PowerScenarioInput) {
  const [cur] = await db.select({ id: powerScenarios.id }).from(powerScenarios).where(and(eq(powerScenarios.id, id), eq(powerScenarios.orgId, orgId)));
  if (!cur) throw notFound("Сценарій не знайдено");
  await checkInput(db, orgId, s);
  const [row] = await db.update(powerScenarios).set({
    ...s, deviceId: needsInverter(s.conditions) ? s.deviceId : null, lastError: null,
    ...(s.enabled ? {} : { state: "idle" }),
  }).where(eq(powerScenarios.id, id)).returning();
  memory.delete(id);
  return row!;
}

export async function setScenarioEnabled(db: Db, orgId: string, id: string, enabled: boolean) {
  const [row] = await db.update(powerScenarios).set({ enabled, ...(enabled ? {} : { state: "idle" }) })
    .where(and(eq(powerScenarios.id, id), eq(powerScenarios.orgId, orgId))).returning();
  if (!row) throw notFound("Сценарій не знайдено");
  memory.delete(id);
  return row;
}

export async function deleteScenario(db: Db, orgId: string, id: string) {
  await db.delete(powerScenarios).where(and(eq(powerScenarios.id, id), eq(powerScenarios.orgId, orgId)));
  memory.delete(id);
}

const memory = new Map<string, ScenarioMemory & { retryAt: number }>();

export interface PowerLog { info: (o: object, m: string) => void; warn: (o: object, m: string) => void }
export type AlertLookup = (c: Extract<PowerCondition, { t: "alert" }>) => Promise<boolean | null>;

/** Один такт усіх увімкнених сценаріїв. Повертає, скільки команд розеткам відправлено. */
export async function runPowerScenarios(db: Db, store: StateStore, log: PowerLog, opts: { now?: number; make?: TuyaFactory; alert?: AlertLookup } = {}): Promise<number> {
  const now = opts.now ?? Date.now();
  const rows = await db.select({ s: powerScenarios, devOrg: devices.orgId }).from(powerScenarios)
    .leftJoin(devices, eq(devices.id, powerScenarios.deviceId)).where(eq(powerScenarios.enabled, true));
  let sent = 0;
  for (const { s, devOrg } of rows) {
    const mem = memory.get(s.id) ?? { since: null, retryAt: 0 };
    memory.set(s.id, mem);
    if (now < mem.retryAt) continue;
    // інвертор відвʼязали від організації — його даними (як і застарілими) нічого не вирішуємо
    let metrics = null;
    if (s.deviceId && devOrg === s.orgId) {
      const snap = await store.get(s.deviceId);
      if (snap && now - Date.parse(snap.updatedAt) <= STALE_MS) metrics = snap.metrics;
    }
    const alerts = new Map<string, boolean | null>();
    for (const c of s.conditions) {
      if (c.t === "alert") alerts.set(JSON.stringify(c), opts.alert ? await opts.alert(c).catch(() => null) : null);
    }
    const ctx: EvalContext = { metrics, now, alert: (c) => alerts.get(JSON.stringify(c)) ?? null };
    // хмару питаємо, лише коли від потужності щось залежить: інша хибна умова вже все вирішила
    if (s.conditions.some((c) => c.t === "plug") && !s.conditions.some((c) => c.t !== "plug" && evalCondition(c, ctx, s.state === "active") === false)) {
      const cred = await credOf(db, s.orgId);
      // зміна чекає підтвердження — беремо свіжий замір, щоб delayS не «підтвердив» той самий сплеск
      const maxAge = mem.since === null ? PLUG_POLL_MS : Math.min(PLUG_POLL_MS, Math.max(PLUG_CONFIRM_MS, s.delayS * 500));
      if (cred) ctx.plug = await plugPower(clientFor(cred, opts.make), now, maxAge);
    }
    const d = decideScenario({ conditions: s.conditions, delayS: s.delayS, state: s.state as ScenarioState }, ctx, mem);
    if (d.kind === "wait") continue;
    const next: ScenarioState = d.kind === "activate" ? "active" : "idle";
    const value = d.kind === "activate" ? s.turnOn : !s.turnOn;
    const command = d.kind === "activate" || s.revert;
    try {
      if (command) {
        const c = await credOf(db, s.orgId);
        if (!c) throw new TuyaError("no_account", "хмару Tuya не підключено");
        const cl = clientFor(c, opts.make);
        const errors: string[] = [];
        for (const t of s.targets) {
          try { await cl.setSwitch(t.tuyaDeviceId, t.code, value); sent++; }
          catch (e) { errors.push(`${t.name || t.tuyaDeviceId}: ${e instanceof Error ? e.message : String(e)}`); }
        }
        snapshots.delete(cl);
        if (errors.length === s.targets.length) throw new Error(errors.join("; "));
        if (errors.length) {
          // частина розеток не відповіла — стан міняємо (решта вже перемкнута), помилку показуємо
          await db.update(powerScenarios).set({ state: next, lastActionAt: new Date(now), lastError: errors.join("; ").slice(0, 300) }).where(eq(powerScenarios.id, s.id));
          log.warn({ scenario: s.id, errors }, "power: частина розеток не перемкнулась");
          continue;
        }
      }
      await db.update(powerScenarios).set({ state: next, lastActionAt: new Date(now), lastError: null }).where(eq(powerScenarios.id, s.id));
      log.info({ scenario: s.id, name: s.name, state: next, value, command }, d.kind === "activate" ? "power: сценарій спрацював" : "power: сценарій завершився");
    } catch (e) {
      mem.retryAt = now + RETRY_MS;
      mem.since = now - s.delayS * 1000;              // умови вже підтверджені — наступна спроба без нового очікування
      await db.update(powerScenarios).set({ lastError: String(e instanceof Error ? e.message : e).slice(0, 300) }).where(eq(powerScenarios.id, s.id));
      log.warn({ scenario: s.id, err: String(e) }, "power: команда розеткам не пройшла");
    }
  }
  return sent;
}
