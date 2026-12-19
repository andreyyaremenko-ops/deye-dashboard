/**
 * Розумні розетки: налаштування хмари Tuya на організацію, список розеток, правила і виконавець.
 *
 * Виконавець (`runPowerRules`) — один такт раз на 10 с у процесі API: бере свіжий стан інвертора зі
 * StateStore, вирішує (engine.ts) і шле команду в Tuya. Стан правила (normal/shed) — у БД, тож
 * перезапуск API не «забуває», що розетку вимкнули ми. Невдала команда не міняє стан і повторюється
 * не частіше раз на хвилину.
 */
import { and, eq } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { devices, powerRules, tuyaAccounts } from "../db/schema.ts";
import { badRequest, notFound } from "../lib/errors.ts";
import type { StateStore } from "../state/store.ts";
import { isTuyaRegion, TuyaClient, TuyaError, type TuyaCredentials, type TuyaDevice } from "../tuya/client.ts";
import { decide, type PowerState, type PowerTrigger, type RuleMemory } from "./engine.ts";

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
  try { return await cl.listDevices(); } catch (e) { throw tuyaHttp(e); }
}

export async function setSwitch(db: Db, orgId: string, tuyaId: string, code: string, value: boolean, make?: TuyaFactory) {
  const cl = await clientOf(db, orgId, make);
  try { await cl.setSwitch(tuyaId, code, value); } catch (e) { throw tuyaHttp(e); }
}

export interface RuleInput {
  deviceId: string; tuyaDeviceId: string; tuyaName?: string; code?: string;
  trigger: PowerTrigger; socBelow?: number | null; delayS?: number; restore?: boolean; enabled?: boolean;
}

async function ownDevice(db: Db, orgId: string, deviceId: string) {
  const [d] = await db.select({ id: devices.id }).from(devices).where(and(eq(devices.id, deviceId), eq(devices.orgId, orgId)));
  if (!d) throw badRequest("Інвертор не належить організації", "power_device");
}

function checkTrigger(trigger: PowerTrigger, socBelow: number | null | undefined) {
  if (trigger === "soc_below" && (socBelow === null || socBelow === undefined)) throw badRequest("Вкажіть поріг заряду", "power_soc");
}

export async function listRules(db: Db, orgId: string) {
  return db.select().from(powerRules).where(eq(powerRules.orgId, orgId)).orderBy(powerRules.createdAt);
}

export async function createRule(db: Db, orgId: string, r: RuleInput) {
  await ownDevice(db, orgId, r.deviceId);
  checkTrigger(r.trigger, r.socBelow);
  const [row] = await db.insert(powerRules).values({
    orgId, deviceId: r.deviceId, tuyaDeviceId: r.tuyaDeviceId, tuyaName: r.tuyaName ?? "", code: r.code ?? "switch_1",
    trigger: r.trigger, socBelow: r.trigger === "soc_below" ? r.socBelow ?? null : null,
    delayS: r.delayS ?? 30, restore: r.restore ?? true, enabled: r.enabled ?? true,
  }).returning();
  return row!;
}

export async function updateRule(db: Db, orgId: string, id: string, patch: Partial<RuleInput>) {
  const [cur] = await db.select().from(powerRules).where(and(eq(powerRules.id, id), eq(powerRules.orgId, orgId)));
  if (!cur) throw notFound("Правило не знайдено");
  if (patch.deviceId) await ownDevice(db, orgId, patch.deviceId);
  const trigger = patch.trigger ?? (cur.trigger as PowerTrigger);
  const socBelow = patch.socBelow !== undefined ? patch.socBelow : cur.socBelow;
  checkTrigger(trigger, socBelow);
  const [row] = await db.update(powerRules).set({
    ...patch, trigger, socBelow: trigger === "soc_below" ? socBelow : null,
    // змінили умову чи вимкнули правило — вважаємо розетку «нашою» лише до наступного рішення
    ...(patch.enabled === false ? { state: "normal" } : {}),
  }).where(eq(powerRules.id, id)).returning();
  memory.delete(id);
  return row!;
}

export async function deleteRule(db: Db, orgId: string, id: string) {
  await db.delete(powerRules).where(and(eq(powerRules.id, id), eq(powerRules.orgId, orgId)));
  memory.delete(id);
}

const memory = new Map<string, RuleMemory & { retryAt: number }>();

export interface PowerLog { info: (o: object, m: string) => void; warn: (o: object, m: string) => void }

/** Один такт усіх увімкнених правил. Повертає, скільки команд відправлено (для тестів і журналу). */
export async function runPowerRules(db: Db, store: StateStore, log: PowerLog, now = Date.now(), make?: TuyaFactory): Promise<number> {
  const rules = await db.select({ r: powerRules, devOrg: devices.orgId }).from(powerRules)
    .innerJoin(devices, eq(devices.id, powerRules.deviceId)).where(eq(powerRules.enabled, true));
  let sent = 0;
  for (const { r, devOrg } of rules) {
    if (devOrg !== r.orgId) continue;                 // інвертор відвʼязали — чужими даними розеткою не керуємо
    const mem = memory.get(r.id) ?? { since: null, retryAt: 0 };
    memory.set(r.id, mem);
    if (now < mem.retryAt) continue;
    const snap = await store.get(r.deviceId);
    const d = decide({ trigger: r.trigger as PowerTrigger, socBelow: r.socBelow, delayS: r.delayS, restore: r.restore, state: r.state as PowerState },
      snap?.metrics ?? null, snap ? Date.parse(snap.updatedAt) : null, now, mem);
    if (d.kind === "wait") continue;
    const next: PowerState = d.kind === "shed" ? "shed" : "normal";
    const value = d.kind === "shed" ? false : d.command;
    try {
      if (d.kind === "shed" || d.command) {
        const c = await credOf(db, r.orgId);
        if (!c) throw new TuyaError("no_account", "хмару Tuya не підключено");
        await clientFor(c, make).setSwitch(r.tuyaDeviceId, r.code, value);
        sent++;
      }
      await db.update(powerRules).set({ state: next, lastActionAt: new Date(now), lastError: null }).where(eq(powerRules.id, r.id));
      log.info({ rule: r.id, device: r.deviceId, plug: r.tuyaName || r.tuyaDeviceId, state: next }, d.kind === "shed" ? "power: розетку вимкнено" : "power: розетку повернуто");
    } catch (e) {
      mem.retryAt = now + RETRY_MS;
      mem.since = now - r.delayS * 1000;              // умова вже підтверджена — наступна спроба без нового очікування
      await db.update(powerRules).set({ lastError: String(e instanceof Error ? e.message : e).slice(0, 300) }).where(eq(powerRules.id, r.id));
      log.warn({ rule: r.id, err: String(e) }, "power: команда розетці не пройшла");
    }
  }
  return sent;
}
