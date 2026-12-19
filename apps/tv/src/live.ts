/**
 * Живі дані: REST для старту + WebSocket з перепідключенням і watchdog.
 * ТБ-браузери засинають і рвуть сокети мовчки — тому:
 *  - якщо 90 с немає жодного повідомлення (включно з pong), сокет перестворюється;
 *  - при поверненні вкладки з фону — теж;
 *  - останній стан завжди лишається на екрані, лише позначається як застарілий.
 */
import type { DeviceState, PublicScreen, ConnStatus, Feeds } from "./types.ts";
import { gridDown } from "@deye/shared/energy";

/** Подія вікна з видом сповіщення (AlertKind), яке кабінет попросив перевірити. */
export const TEST_ALERT_EVENT = "sh:test-alert";
/** Повідомлення з телеграм-бота закладу (голосове): detail — тіло WS-повідомлення tg_message. */
export const TG_MESSAGE_EVENT = "sh:tg-message";
/** Розмовний аватар: detail — WS-повідомлення avatar_state / avatar_reply (AvatarScreenMsg). */
export const AVATAR_EVENT = "sh:avatar";
/** Розмова з голосовим асистентом почалась чи закінчилась (detail: AssistantScreenMsg). */
export const ASSISTANT_EVENT = "sh:assistant";
/** Те саме від самого віджета, коли він дізнався стан з API (ТБ увімкнули посеред розмови або WS пропустив подію). */
export const ASSISTANT_SYNC = "sh:assistant-sync";

const STALE_MS = 60_000;
const WATCHDOG_MS = 90_000;

export interface LiveStore {
  screen: PublicScreen | null;
  states: Map<string, DeviceState>;
  /** історія SOC за останню годину для прогнозу часу на батареї: deviceId -> [[epochMs, soc]] */
  socHistory: Map<string, [number, number][]>;
  /** коли зникла мережа (epochMs); null — мережа є; відсутній ключ — невідомо (сторінка відкрита під час відключення) */
  outageSince: Map<string, number | null>;
  feeds: Feeds;
  status: ConnStatus;
  error: string | null;
}

export function startLive(token: string, onChange: (s: LiveStore) => void) {
  const store: LiveStore = { screen: null, states: new Map(), socHistory: new Map(), outageSince: new Map(), feeds: { weather: null, alert: null }, status: "connecting", error: null };
  const trackOutage = (st: DeviceState) => {
    const down = gridDown(st.metrics);
    const prev = store.outageSince.get(st.deviceId);
    if (!down) store.outageSince.set(st.deviceId, null);
    else if (prev === null) store.outageSince.set(st.deviceId, Date.parse(st.updatedAt) || Date.now());
  };
  const trackSoc = (st: DeviceState) => {
    const soc = st.metrics.bat_soc; if (typeof soc !== "number") return;
    const t = Date.parse(st.updatedAt) || Date.now();
    const h = store.socHistory.get(st.deviceId) ?? [];
    if (h.length && h[h.length - 1]![0] >= t) return;
    h.push([t, soc]); while (h.length && h[0]![0] < t - 3600_000) h.shift();
    store.socHistory.set(st.deviceId, h);
  };
  let ws: WebSocket | null = null;
  let reconnectTimer: number | undefined;
  let lastMsg = Date.now();
  let backoff = 1000;
  let stopped = false;
  const emit = () => onChange({ ...store, states: new Map(store.states), socHistory: new Map(store.socHistory) });

  async function load() {
    try {
      const r = await fetch(`/api/public/screens/${encodeURIComponent(token)}`, { cache: "no-store" });
      if (!r.ok) { store.error = r.status === 404 ? "Екран не знайдено або посилання перевипущене" : `Помилка ${r.status}`; store.status = "offline"; emit(); return false; }
      const s = (await r.json()) as PublicScreen;
      store.screen = s;
      if (s.feeds) store.feeds = s.feeds;
      for (const st of s.states) store.states.set(st.deviceId, st);
      store.error = null;
      emit();
      return true;
    } catch {
      store.error = "Немає звʼязку з сервером"; store.status = "offline"; emit(); return false;
    }
  }

  function connect() {
    if (stopped) return;
    // Старий сокет відʼєднуємо до закриття: його onclose інакше запланує ще одне перепідключення, яке закриє
    // щойно відкритий сокет, — і так по колу кожні 2 с (сотні підключень на годину, база стоїть у черзі).
    const old = ws;
    if (old) { old.onopen = old.onmessage = old.onclose = old.onerror = null; try { old.close(); } catch { /* ignore */ } }
    clearTimeout(reconnectTimer);
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const sock = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(token)}`);
    ws = sock;
    sock.onopen = () => { lastMsg = Date.now(); store.status = "live"; emit(); };
    sock.onmessage = (ev) => {
      lastMsg = Date.now();
      let msg: any;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === "hello") {
        backoff = 1000;   // скидаємо паузу лише коли сервер справді відповів, а не на голому open
        for (const st of msg.states as DeviceState[]) store.states.set(st.deviceId, st);
        if (msg.feeds) store.feeds = msg.feeds as Feeds;
      } else if (msg.type === "config") {
        // екран змінили в кабінеті: новий конфіг без перезавантаження
        store.screen = msg.screen as PublicScreen;
        for (const st of (msg.screen as PublicScreen).states) store.states.set(st.deviceId, st);
        if ((msg.screen as PublicScreen).feeds) store.feeds = (msg.screen as PublicScreen).feeds!;
      } else if (msg.type === "state") {
        const st = { deviceId: msg.deviceId, updatedAt: msg.updatedAt, metrics: msg.metrics, stale: false };
        store.states.set(msg.deviceId, st); trackSoc(st); trackOutage(st);
      } else if (msg.type === "tg_message") {
        window.dispatchEvent(new CustomEvent(TG_MESSAGE_EVENT, { detail: msg }));
        return;
      } else if (msg.type === "avatar_state" || msg.type === "avatar_reply") {
        window.dispatchEvent(new CustomEvent(AVATAR_EVENT, { detail: msg }));
        return;
      } else if (msg.type === "assistant") {
        window.dispatchEvent(new CustomEvent(ASSISTANT_EVENT, { detail: msg }));
        return;
      } else if (msg.type === "test_alert") {
        // перевірка сповіщень з кабінету: стану не змінює, лише подія для app.tsx
        window.dispatchEvent(new CustomEvent(TEST_ALERT_EVENT, { detail: msg.kind }));
        return;
      } else if (msg.type === "feed") {
        // погода або тривога оновились на сервері
        store.feeds = { ...store.feeds, [msg.name as "weather" | "alert"]: msg.data };
      }
      store.status = "live";
      emit();
    };
    sock.onclose = () => { if (stopped || ws !== sock) return; store.status = "reconnecting"; emit(); scheduleReconnect(); };
    sock.onerror = () => { try { sock.close(); } catch { /* ignore */ } };
  }

  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    reconnectTimer = window.setTimeout(async () => {
      backoff = Math.min(backoff * 2, 30_000);
      if (!store.screen) await load();
      connect();
    }, backoff);
  }

  // watchdog: мовчазний сокет, застарілість, повернення з фону
  const tick = window.setInterval(() => {
    const now = Date.now();
    if (store.status === "live" && now - lastMsg > WATCHDOG_MS) { store.status = "reconnecting"; emit(); connect(); }
    let changed = false;
    for (const st of store.states.values()) {
      const stale = now - Date.parse(st.updatedAt) > STALE_MS;
      if (stale !== st.stale) { st.stale = stale; changed = true; }
    }
    if (changed) emit();
  }, 5000);
  const onVisible = () => { if (document.visibilityState === "visible" && ws?.readyState !== WebSocket.OPEN) connect(); };
  document.addEventListener("visibilitychange", onVisible);

  // раз на добу повне перезавантаження: витоки памʼяті в ТБ-браузерах
  const reload = window.setTimeout(() => location.reload(), 24 * 3600_000);

  void load().then((ok) => { if (ok) connect(); else scheduleReconnect(); });

  return () => {
    stopped = true; clearInterval(tick); clearTimeout(reconnectTimer); clearTimeout(reload);
    document.removeEventListener("visibilitychange", onVisible); try { ws?.close(); } catch { /* ignore */ }
  };
}
