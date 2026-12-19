/**
 * Телеметрія Felicity (IVEM, Type 80) з топіка `iot`: той самий JSON, що модуль віддає локально
 * на 53970 (`wifilocalMonitor:get dev real infor`). Масиви — рядок = величина, стовпці = фази / MPPT.
 *
 * Звірено з живим IVEM6048 (2026-12-19, без мережі й без PV, від батареї) і метриками, які для того
 * самого інвертора слав cordteh:
 *   Batt[0][0] мВ, Batt[1][0] 0.1 А і Batt[2][0] Вт — мінус = розряд (у нас навпаки, як у Deye);
 *   Batsoc[0][0] 0.01 %; ACout[0] 0.1 В, ACout[2] 0.01 Гц, ACout[3] = [Вт, ВА, …]; BatTem °C.
 * Мережа (2026-12-19, заряд від мережі без навантаження): ACin[0] 0.1 В, ACin[2] 0.01 Гц, ACin[3] — див. grid_w;
 * ACin[1] (струм) при цьому 0. За аналогією з ACout, ще не бачені ненульовими: PV (рядки V/A/W, стовпці MPPT),
 * ACout[1] (0.1 А), Temp[0][0] (0.1 °C, найгарячіший датчик). Лічильники Energy поки не беремо:
 * на стенді всі нулі, а неправильний масштаб зіпсував би місячну статистику.
 */
import type { Metrics } from "@deye/register-maps";
import { sha256hex } from "../lib/crypto.ts";

type Row = (number | null)[];
type Grid = Row[] | undefined;

export interface FelicityIot {
  Type?: number;
  DevSN?: string;
  wifiSN?: string;
  lPerc?: number;
  BatTem?: number;
  ACin?: Row[];
  ACout?: Row[];
  PV?: Row[];
  Temp?: Row[];
  Batt?: Row[];
  Batsoc?: Row[];
}

const num = (g: Grid, r: number, c: number): number | null => {
  const v = g?.[r]?.[c];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
};
const round = (v: number) => Math.round(v * 1000) / 1000;

/** Пакет інвертора, а не BMS: другий `iot` того самого модуля несе BattList і не має ACout. */
export const isInverterIot = (o: unknown): o is FelicityIot =>
  !!o && typeof o === "object" && Array.isArray((o as FelicityIot).ACout);

export function toMetrics(p: FelicityIot): Metrics {
  const m: Metrics = {};
  const put = (k: string, v: number | null, scale = 1) => { if (v !== null) m[k] = round(v * scale); };

  put("load_v_l1", num(p.ACout, 0, 0), 0.1);
  put("load_a_l1", num(p.ACout, 1, 0), 0.1);
  put("load_hz", num(p.ACout, 2, 0), 0.01);
  put("load_w", num(p.ACout, 3, 0));
  put("load_va", num(p.ACout, 3, 1));
  if (typeof p.lPerc === "number") put("load_pct", p.lPerc);

  put("grid_v_l1", num(p.ACin, 0, 0), 0.1);
  put("grid_a_l1", num(p.ACin, 1, 0), 0.1);
  put("grid_hz", num(p.ACin, 2, 0), 0.01);
  // ACin[3] = [Вт на навантаження в обхід, Вт зарядного з мережі]: при заряді від мережі без навантаження
  // перше 0, друге ≈ Batt[2][0] + втрати (1060 Вт при 1019 Вт у батарею) і дорівнює Batt[2][1].
  // Мережа = сума. Перший стовпець ненульовим ще не бачили.
  const gw0 = num(p.ACin, 3, 0), gw1 = num(p.ACin, 3, 1);
  if (gw0 !== null || gw1 !== null) m.grid_w = round((gw0 ?? 0) + (gw1 ?? 0));

  let pv = 0, anyPv = false;
  for (let i = 0; i < 3; i++) {
    const v = num(p.PV, 0, i), a = num(p.PV, 1, i), w = num(p.PV, 2, i);
    if (v === null && w === null) continue;
    if (i > 0 && !v && !w) continue;             // стовпці на 3 MPPT є завжди; порожні входи не показуємо
    put(`pv${i + 1}_v`, v, 0.1);
    put(`pv${i + 1}_a`, a, 0.1);
    put(`pv${i + 1}_w`, w);
    if (w !== null) { pv += w; anyPv = true; }
  }
  if (anyPv) m.pv_w = round(pv);

  const mv = num(p.Batt, 0, 0), da = num(p.Batt, 1, 0), w = num(p.Batt, 2, 0);
  if (mv !== null) m.bat_v = round(mv / 1000);
  if (da !== null) m.bat_a = round(-da / 10);                 // наш знак: плюс = розряд
  if (w !== null) m.bat_w = round(-w);
  else if (mv !== null && da !== null) m.bat_w = round((mv / 1000) * (-da / 10));
  put("bat_soc", num(p.Batsoc, 0, 0), 0.01);
  if (typeof p.BatTem === "number") put("bat_temp_c", p.BatTem);
  put("temp_heatsink_c", num(p.Temp, 0, 0), 0.1);
  return m;
}

/** Серійник модуля з наліпки («I» + цифри) — clientId MQTT. Решту відкидаємо: порт відкритий у світ. */
export const SN_RE = /^[A-Z][0-9]{8,30}$/;

export const felicityDeviceId = (wifiSN: string) => sha256hex(`felicity:${wifiSN}`).slice(0, 12);
/** Код привʼязки — останні 10 цифр серійника модуля (поле коду в кабінеті до 12 символів), як в Anenji. */
export const felicityClaimCode = (wifiSN: string) => wifiSN.replace(/[^0-9]/g, "").slice(-10);
