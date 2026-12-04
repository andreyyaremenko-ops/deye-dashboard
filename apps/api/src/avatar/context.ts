/**
 * Що аватар знає про заклад: меню з віджетів екрана, стан станції (світло, батарея, автономія), тривога.
 * Збирається з того ж publicScreen, що бачить ТБ: аватар не знає більше, ніж показує екран.
 */
import { estimateRuntime, fmtHours, gridDown } from "@deye/shared/energy";
import { priceText, type AvatarVenue } from "@deye/shared/avatar";
import type { AlertFeed } from "@deye/shared/feeds";
import type { DeviceStateSnapshot } from "../state/store.ts";
import type { publicScreen } from "../screens/service.ts";

type PublicScreen = Awaited<ReturnType<typeof publicScreen>>;

/** Скільки позицій меню віддавати агенту: великий промпт — повільніша й дорожча відповідь. */
const MAX_ITEMS = 150;

export function buildVenue(screen: PublicScreen, states: DeviceStateSnapshot[], alert: AlertFeed | null): AvatarVenue {
  const menu: AvatarVenue["menu"] = [];
  let left = MAX_ITEMS;
  for (const m of Object.values(screen.menus)) {
    for (const sec of m.sections) {
      if (left <= 0) break;
      const items = sec.items.slice(0, left).map((i) => ({
        name: i.name, price: priceText(i.price), volume: i.volume ?? null, description: i.description ?? null, inStock: i.inStock,
      }));
      left -= items.length;
      if (items.length) menu.push({ section: sec.name, items });
    }
  }
  const byId = new Map(states.map((s) => [s.deviceId, s]));
  const energy: AvatarVenue["energy"] = [];
  for (const d of screen.devices) {
    const st = byId.get(d.id);
    if (!st) continue;
    const m = st.metrics;
    const est = estimateRuntime(m, { capacityKwh: d.batteryKwh, minSoc: d.minSoc ?? 20, assumeLoad: true });
    energy.push({
      gridDown: gridDown(m),
      batterySoc: typeof m.bat_soc === "number" ? m.bat_soc : null,
      runtime: est && d.batteryKwh ? fmtHours(est.hours) : null,
      pvW: typeof m.pv_w === "number" ? Math.round(m.pv_w) : null,
    });
  }
  const alertText = alert
    ? alert.active ? `повітряна тривога${alert.level === "red" ? " (ракетна небезпека)" : alert.level === "yellow" ? " (загроза дронів)" : ""}, ${alert.region ?? alert.oblast}` : null
    : null;
  return { screenName: screen.name, place: screen.location?.name ?? null, menu, energy, alert: alertText };
}
