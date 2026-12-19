/**
 * Рішення сценарію розеток — чисті функції, без БД і мережі.
 *
 * Сценарій активується, коли всі його умови виконуються безперервно delayS, і деактивується, коли
 * хоч одна перестала виконуватись — теж після delayS (короткий провал напруги чи хмарка не клацають
 * розеткою). Числові пороги мають гістерезис: активний сценарій тримається, доки величина не відійде
 * від порогу на SOC_HYST % чи на 10 % потужності (не менше 100 Вт). Умова, для якої немає даних
 * (застаріла телеметрія, тривога невідома), нічого не змінює — ні в той, ні в інший бік.
 */
import { gridDown, type Metrics, type PowerCondition } from "@deye/shared";

export const STALE_MS = 2 * 60_000;
export const SOC_HYST = 5;

export type ScenarioState = "idle" | "active";
export interface ScenarioMemory { since: number | null }

export interface EvalContext {
  metrics: Metrics | null;            // null — інвертора немає або дані застарілі
  now: number;
  /** Чи активна тривога для умови; null — стрічка тривог недоступна. */
  alert: (c: Extract<PowerCondition, { t: "alert" }>) => boolean | null;
  /** Потужність розетки, Вт; null — не в мережі, не міряє або хмара мовчить. */
  plug?: (tuyaDeviceId: string) => number | null;
}

const num = (m: Metrics | null, k: string) => (m && typeof m[k] === "number" ? (m[k] as number) : null);
const hasGridV = (m: Metrics) => ["grid_v_l1", "grid_v_l2", "grid_v_l3", "grid_v"].some((k) => num(m, k) !== null);

/** Київський час: хвилини від півночі і день тижня 1 = пн … 7 = нд. */
export function kyivClock(now: number): { min: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(new Date(now));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(get("weekday")) + 1;
  return { min: Number(get("hour")) * 60 + Number(get("minute")), day };
}

const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

function threshold(x: number | null, op: "lt" | "gt", v: number, hyst: number, active: boolean): boolean | null {
  if (x === null) return null;
  const h = active ? hyst : 0;
  return op === "lt" ? x < v + h : x > v - Math.min(h, v / 2);   // малий поріг: запас не більший за половину, інакше умова не минула б ніколи
}

/** true / false — виконується чи ні; null — даних немає. `active` — сценарій зараз увімкнений (для гістерезису). */
export function evalCondition(c: PowerCondition, ctx: EvalContext, active: boolean): boolean | null {
  const m = ctx.metrics;
  switch (c.t) {
    case "grid": return m && hasGridV(m) ? gridDown(m) === c.down : null;
    case "soc": return threshold(num(m, "bat_soc"), c.op, c.v, SOC_HYST, active);
    case "pv": return threshold(num(m, "pv_w"), c.op, c.v, Math.max(100, c.v * 0.1), active);
    case "load": return threshold(num(m, "load_w"), c.op, c.v, Math.max(100, c.v * 0.1), active);
    case "plug": return threshold(ctx.plug?.(c.tuyaDeviceId) ?? null, c.op, c.v, Math.max(10, c.v * 0.1), active);
    case "time": {
      const { min, day } = kyivClock(ctx.now);
      const from = toMin(c.from), to = toMin(c.to);
      // через північ: 23:00–07:00 у вівторок вранці — це ще «понеділкова ніч»
      const overnight = from > to;
      const inside = from === to ? true : overnight ? min >= from || min < to : min >= from && min < to;
      if (!inside) return false;
      if (!c.days.length) return true;
      const startDay = overnight && min < to ? (day === 1 ? 7 : day - 1) : day;
      return c.days.includes(startDay);
    }
    case "alert": return ctx.alert(c);
  }
}

export type ScenarioDecision = { kind: "wait"; reason: string } | { kind: "activate" } | { kind: "deactivate" };

export function decideScenario(s: { conditions: PowerCondition[]; delayS: number; state: ScenarioState }, ctx: EvalContext, mem: ScenarioMemory): ScenarioDecision {
  const active = s.state === "active";
  const vals = s.conditions.map((c) => evalCondition(c, ctx, active));
  // без даних не міняємо нічого — але одна точно хибна умова вже означає «не всі виконуються»
  const want: boolean | null = vals.includes(false) ? false : vals.includes(null) ? null : true;
  if (want === null) { mem.since = null; return { kind: "wait", reason: "немає даних для умов" }; }
  if (want === active) { mem.since = null; return { kind: "wait", reason: "без змін" }; }
  if (mem.since === null) mem.since = ctx.now;
  if (ctx.now - mem.since < s.delayS * 1000) return { kind: "wait", reason: "чекаємо підтвердження" };
  mem.since = null;
  return want ? { kind: "activate" } : { kind: "deactivate" };
}
