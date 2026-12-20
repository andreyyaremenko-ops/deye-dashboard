/**
 * Постійна адреса сервера в логері EyBond (параметр 21) — лише на явне прохання власника: `wanted` ставить скрипт
 * підключення (токен адміна) або кнопка «Повернути на SmartESS». Виконується на початку зʼєднання, одразу після heartbeat:
 * прочитати -> зберегти старе -> записати -> перечитати -> перезапустити Wi-Fi модуль (без цього нова адреса не діє).
 */
import { and, eq } from "drizzle-orm";
import { devices, eybondLinks } from "../db/schema.ts";
import type { Db } from "../enroll/common.ts";
import { conflict, notFound } from "../lib/errors.ts";
import type { EybondLink } from "./link.ts";

export const WANTED_TTL_MS = 30 * 60_000;
export const FACTORY_SERVER = "dtu_ess.eybond.com,18899,TCP";
const P_SERVER = 21, P_RESTART = 29;
const SERVER_RE = /^[A-Za-z0-9._-]{1,80},\d{1,5},(TCP|UDP|SSL)$/i;

export type Wanted = "attach" | "restore";
export interface Home { host: string; port: number }
export const homeParam = (h: Home) => `${h.host},${h.port},TCP`;

export async function setWanted(db: Db, deviceId: string, wanted: Wanted, now = Date.now()) {
  const set = { wanted, wantedUntil: new Date(now + WANTED_TTL_MS), error: null, updatedAt: new Date(now) };
  await db.insert(eybondLinks).values({ deviceId, ...set }).onConflictDoUpdate({ target: eybondLinks.deviceId, set });
}

/** permanent — логер сам прийшов із нашою адресою в налаштуваннях; error — записати її не вдалося. */
export async function linkState(db: Db, deviceId: string) {
  const [l] = await db.select().from(eybondLinks).where(eq(eybondLinks.deviceId, deviceId));
  return { permanent: !!l && !l.wanted && !l.error, error: l?.error ?? null };
}

/** Кнопка в кабінеті: логер має бути на звʼязку, інакше записати в нього нічого. */
export async function requestRestore(db: Db, orgId: string, deviceId: string, hw: string) {
  const [d] = await db.select({ online: devices.online }).from(devices).where(and(eq(devices.id, deviceId), eq(devices.orgId, orgId), eq(devices.hw, hw)));
  if (!d) throw notFound("Пристрій не знайдено");
  if (!d.online) throw conflict("Логер зараз не на звʼязку — спробуйте, коли він буде онлайн", "offline");
  await setWanted(db, deviceId, "restore");
}

/** "restarted" — логер перезапускається і прийде (або піде) за новою адресою, це зʼєднання закриваємо. */
export async function provision(db: Db, link: EybondLink, deviceId: string, home: Home, now = Date.now()): Promise<"none" | "restarted" | "failed"> {
  const [l] = await db.select().from(eybondLinks).where(eq(eybondLinks.deviceId, deviceId));
  if (!l?.wanted || !l.wantedUntil || l.wantedUntil.getTime() < now) return "none";
  const save = (set: Partial<typeof eybondLinks.$inferInsert>) => db.update(eybondLinks).set({ ...set, updatedAt: new Date() }).where(eq(eybondLinks.deviceId, deviceId));
  const fail = async (error: string) => { await save({ wanted: null, error }); return "failed" as const; };

  const cur = await link.getParam(P_SERVER);
  if (cur === null) return fail("логер не віддав адресу сервера");
  const ours = homeParam(home);
  const target = l.wanted === "attach" ? ours : l.prevServer ?? FACTORY_SERVER;
  if (cur === target) { await save({ wanted: null, error: null }); return "none"; }
  if (l.wanted === "attach" && cur !== ours) await save({ prevServer: SERVER_RE.test(cur) ? cur : null });   // до запису: інакше нема як повернути

  await link.setParam(P_SERVER, target);
  if ((await link.getParam(P_SERVER)) !== target) {
    if (SERVER_RE.test(cur)) await link.setParam(P_SERVER, cur);
    return fail("логер не прийняв нову адресу сервера");
  }
  // attach знімемо, коли логер прийде вже сам; після restore він до нас не повернеться
  if (l.wanted === "restore") await save({ wanted: null, error: null });
  if (!(await link.setParam(P_RESTART, "1"))) return fail("логер не перезапустився: вимкніть його з живлення на 10 секунд");
  return "restarted";
}
