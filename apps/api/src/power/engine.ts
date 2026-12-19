/**
 * Рішення правила розетки — чиста функція, без БД і мережі.
 *
 * Умова мусить протриматись delayS безперервно (короткий провал напруги чи один дивний замір не клацає
 * розеткою); застарілі дані (> STALE_MS) не дають ні вимкнути, ні увімкнути — інвертор міг просто
 * втратити звʼязок. Мережа — та сама `gridDown`, що й на ТБ (напруга всіх фаз < 100 В). Заряд —
 * з гістерезисом SOC_HYST, щоб розетка не тріпалась навколо порогу.
 */
import { gridDown, type Metrics } from "@deye/shared";

export const STALE_MS = 2 * 60_000;
export const SOC_HYST = 5;

export type PowerTrigger = "grid_down" | "soc_below";
export type PowerState = "normal" | "shed";

export interface RuleView { trigger: PowerTrigger; socBelow: number | null; delayS: number; restore: boolean; state: PowerState }
/** Памʼять між тактами: відколи умова вимагає змінити стан. */
export interface RuleMemory { since: number | null }

export type Decision =
  | { kind: "wait"; reason: string }
  | { kind: "shed" }                       // вимкнути розетку, стан -> shed
  | { kind: "restore"; command: boolean }; // стан -> normal; command — чи вмикати розетку

const num = (m: Metrics, k: string) => (typeof m[k] === "number" ? (m[k] as number) : null);
const hasGridV = (m: Metrics) => ["grid_v_l1", "grid_v_l2", "grid_v_l3", "grid_v"].some((k) => num(m, k) !== null);

/** true — умова «відключити» діє; false — минула; null — даних для рішення немає. */
export function conditionActive(r: RuleView, m: Metrics): boolean | null {
  if (r.trigger === "grid_down") return hasGridV(m) ? gridDown(m) : null;
  const soc = num(m, "bat_soc");
  if (soc === null || r.socBelow === null) return null;
  // у стані shed повертаємо лише після підзаряду на SOC_HYST
  return r.state === "shed" ? soc < r.socBelow + SOC_HYST : soc < r.socBelow;
}

export function decide(r: RuleView, m: Metrics | null, updatedAt: number | null, now: number, mem: RuleMemory): Decision {
  if (!m || updatedAt === null || now - updatedAt > STALE_MS) { mem.since = null; return { kind: "wait", reason: "немає свіжих даних інвертора" }; }
  const active = conditionActive(r, m);
  if (active === null) { mem.since = null; return { kind: "wait", reason: "інвертор не передає потрібну величину" }; }
  const want: PowerState = active ? "shed" : "normal";
  if (want === r.state) { mem.since = null; return { kind: "wait", reason: "без змін" }; }
  if (mem.since === null) mem.since = now;
  if (now - mem.since < r.delayS * 1000) return { kind: "wait", reason: "чекаємо підтвердження" };
  mem.since = null;
  return want === "shed" ? { kind: "shed" } : { kind: "restore", command: r.restore };
}
