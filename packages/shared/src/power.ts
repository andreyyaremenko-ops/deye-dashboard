/**
 * Сценарії розумних розеток (Tuya): умови, що мають виконуватись одночасно, і розетки, які сценарій
 * вмикає чи вимикає. Схема спільна: кабінет будує сценарій, API перевіряє той самий zod.
 * Рішення (гістерезис, затримка, застарілі дані) — apps/api/src/power/engine.ts.
 */
import { z } from "zod";

const op = z.enum(["lt", "gt"]);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const powerConditionSchema = z.discriminatedUnion("t", [
  /** down: true — мережі немає (та сама gridDown, що на ТБ); false — мережа є. */
  z.object({ t: z.literal("grid"), down: z.boolean() }),
  /** Заряд батареї, %. */
  z.object({ t: z.literal("soc"), op, v: z.number().int().min(1).max(100) }),
  /** Генерація сонця, Вт. */
  z.object({ t: z.literal("pv"), op, v: z.number().int().min(0).max(1_000_000) }),
  /** Споживання, Вт. */
  z.object({ t: z.literal("load"), op, v: z.number().int().min(0).max(1_000_000) }),
  /** Потужність, яку зараз бере розетка Tuya (вона сама її міряє), Вт. */
  z.object({ t: z.literal("plug"), tuyaDeviceId: z.string().regex(/^[A-Za-z0-9]{6,64}$/), name: z.string().max(100).default(""), op, v: z.number().int().min(1).max(100_000) }),
  /** Проміжок за Києвом [from, to); через північ — теж. days: 1 = пн … 7 = нд; порожньо — щодня. */
  z.object({ t: z.literal("time"), from: hhmm, to: hhmm, days: z.array(z.number().int().min(1).max(7)).max(7).default([]) }),
  /** Повітряна тривога: уся область або громада/район (regionId), як локація екрана. */
  z.object({ t: z.literal("alert"), oblast: z.string().min(2).max(60), regionId: z.string().max(20).nullable().default(null), regionName: z.string().max(120).nullable().default(null) }),
]);
export type PowerCondition = z.infer<typeof powerConditionSchema>;

export const powerTargetSchema = z.object({
  tuyaDeviceId: z.string().regex(/^[A-Za-z0-9]{6,64}$/),
  code: z.string().regex(/^switch(_\d{1,2})?$/),
  name: z.string().max(100).default(""),
});
export type PowerTarget = z.infer<typeof powerTargetSchema>;

export const powerScenarioInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  /** Інвертор — лише для умов про мережу, заряд, сонце, споживання. */
  deviceId: z.string().min(1).max(64).nullable().default(null),
  conditions: z.array(powerConditionSchema).min(1).max(8),
  targets: z.array(powerTargetSchema).min(1).max(20),
  /** true — умови виконались -> увімкнути розетки; false -> вимкнути. */
  turnOn: z.boolean(),
  /** Коли умови минули — зворотна дія; інакше розетки лишаються як є. */
  revert: z.boolean().default(true),
  delayS: z.number().int().min(0).max(3600).default(30),
  enabled: z.boolean().default(true),
});
export type PowerScenarioInput = z.infer<typeof powerScenarioInputSchema>;

export const ENERGY_CONDITIONS = new Set<PowerCondition["t"]>(["grid", "soc", "pv", "load"]);
export const needsInverter = (cs: PowerCondition[]) => cs.some((c) => ENERGY_CONDITIONS.has(c.t));

/**
 * Умова дивиться на потужність тієї ж розетки, яку сценарій перемикає, і має зворотну дію: вимкнули ->
 * потужність 0 -> умова минула -> увімкнули -> знову. Таке клацало б без кінця, тож не дозволяємо.
 */
export const selfLoop = (s: Pick<PowerScenarioInput, "conditions" | "targets" | "revert">) =>
  s.revert && s.conditions.some((c) => c.t === "plug" && s.targets.some((t) => t.tuyaDeviceId === c.tuyaDeviceId));

const DAY = ["", "пн", "вт", "ср", "чт", "пт", "сб", "нд"];
const kw = (w: number) => (w >= 1000 ? `${(w / 1000).toLocaleString("uk-UA", { maximumFractionDigits: 1 })} кВт` : `${w} Вт`);
const cmp = (o: "lt" | "gt") => (o === "lt" ? "<" : ">");

export function describeCondition(c: PowerCondition): string {
  switch (c.t) {
    case "grid": return c.down ? "мережі немає" : "мережа є";
    case "soc": return `заряд ${cmp(c.op)} ${c.v} %`;
    case "pv": return `сонце ${cmp(c.op)} ${kw(c.v)}`;
    case "load": return `споживання ${cmp(c.op)} ${kw(c.v)}`;
    case "plug": return `${c.name || "розетка"} ${cmp(c.op)} ${kw(c.v)}`;
    case "time": return `${c.from}–${c.to}${c.days.length && c.days.length < 7 ? ` (${[...c.days].sort().map((d) => DAY[d]).join(", ")})` : ""}`;
    case "alert": return `тривога: ${c.regionName ?? c.oblast}`;
  }
}
