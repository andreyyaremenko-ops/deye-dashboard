import mqtt from "mqtt";
import { buildApp } from "./app.ts";
import { auth } from "./auth/index.ts";
import { config } from "./config.ts";
import { db, sql } from "./db/client.ts";
import { dispatch, type IngestDeps } from "./mqtt/ingest.ts";
import { RedisStateStore } from "./state/store.ts";
import { startLoggerServer } from "./solarman/server.ts";
import { startAnenjiServer } from "./anenji/server.ts";
import { createEybond, parseUpstream } from "./eybond/server.ts";
import { parseUdpTokens, startUdpJsonServer } from "./udpjson/server.ts";
import { loadTlsCert, startFelicityServer, upstreamFactory } from "./felicity/server.ts";
import { runPowerScenarios } from "./power/service.ts";
import { createMonoClient } from "./billing/mono.ts";
import { expireSubscriptions } from "./billing/service.ts";
import { notifyExpired, sendExpiryReminders } from "./billing/reminders.ts";
import { createMailer } from "./mail/index.ts";
import { FeedHub, webhookSecret, webhookUrlFor } from "./feeds/hub.ts";
import { mediamtxStatus } from "./live/status.ts";
import { httpTelegramClient, type TelegramBot } from "./telegram/client.ts";
import { sha256 } from "./lib/crypto.ts";
import { livekitOps } from "./assistant/livekit.ts";
import { parseAgentTokens } from "./routes/avatar.ts";

const store = new RedisStateStore(config.REDIS_URL);
// погода/тривоги: стартує після buildApp, щоб писати в app.log
const feeds = new FeedHub({ db, store, alertsUrl: config.ALERTS_URL === "off" ? null : config.ALERTS_URL, alertsKey: config.ALERTS_API_KEY ?? null, alertsApi: config.ALERTS_API,
  webhookUrl: config.ALERTS_API_KEY && config.PUBLIC_URL.startsWith("https://") ? webhookUrlFor(config.PUBLIC_URL, config.ALERTS_API_KEY) : null,
  log: { info: (o, m) => app.log.info(o, m), warn: (o, m) => app.log.warn(o, m) } });
// телеграм-бот: секрет вебхука виводимо з токена (окремо зберігати не треба), username — після getMe
const telegram: TelegramBot | null = config.TELEGRAM_BOT_TOKEN
  ? { client: httpTelegramClient(config.TELEGRAM_BOT_TOKEN), secret: sha256("telegram-webhook:" + config.TELEGRAM_BOT_TOKEN).slice(0, 40), info: { username: null } }
  : null;
// Страховка: тимчасовий збій (база ще стартує після аварійного перезавантаження сервера) у забутому промісі не має
// валити весь API — Docker тоді перезапускав контейнер і залишав зайняті порти (інцидент 2026-12-10). Лише в журнал.
let appRef: { log: { error: (o: object, m: string) => void } } | null = null;
process.on("unhandledRejection", (err) => {
  const msg = { err: err instanceof Error ? err.stack ?? err.message : String(err) };
  if (appRef) appRef.log.error(msg, "unhandled rejection"); else console.error("unhandled rejection", msg.err);
});
let anenji: ReturnType<typeof startAnenjiServer> | null = null;
const eybondHome = { host: new URL(config.PUBLIC_URL).hostname, port: config.ANENJI_PORT };
let eybond: ReturnType<typeof createEybond> | null = null;
let udpJson: ReturnType<typeof startUdpJsonServer> | null = null;
const app = await buildApp({
  db, auth, store, feeds,
  anenjiSessions: () => anenji?.list() ?? [],
  eybondSessions: () => eybond?.list() ?? [],
  eybondHome, eybondKick: (id) => eybond?.kick(id),
  udpSenders: () => udpJson?.list() ?? [],
  alertsWebhookSecret: config.ALERTS_API_KEY ? webhookSecret(config.ALERTS_API_KEY) : null,
  publicUrl: config.PUBLIC_URL,
  mqttInternalUser: config.MQTT_INTERNAL_USER,
  mqttInternalPass: config.MQTT_INTERNAL_PASS,
  liveInternalPass: config.LIVE_INTERNAL_PASS,
  liveOnline: config.LIVE_INTERNAL_PASS ? mediamtxStatus(config.LIVE_MTX_API, config.LIVE_INTERNAL_PASS) : undefined,
  telegram,
  assistant: config.LIVEKIT_API_KEY && config.LIVEKIT_API_SECRET ? {
    internalSecret: config.LIVEKIT_API_SECRET,
    livekit: livekitOps({ key: config.LIVEKIT_API_KEY, secret: config.LIVEKIT_API_SECRET, internalUrl: config.LIVEKIT_INTERNAL_URL,
      publicUrl: config.LIVEKIT_PUBLIC_URL || `${config.PUBLIC_URL.replace(/\/$/, "").replace(/^http/, "ws")}/livekit` }),
  } : null,
  avatarAgents: parseAgentTokens(config.AVATAR_AGENT_TOKENS),
  mediaRoot: config.MEDIA_ROOT,
  felicity: config.FELICITY_PORT ? { host: config.FELICITY_PUBLIC_HOST || new URL(config.PUBLIC_URL).hostname, port: config.FELICITY_PORT } : null,
  mono: config.MONO_TOKEN ? createMonoClient(config.MONO_TOKEN, config.MONO_API) : null,
  imageProviders: [config.XAI_API_KEY && "xai", config.OPENAI_API_KEY && "openai"].filter((x): x is string => !!x),
  logger: {
    level: config.NODE_ENV === "production" ? "info" : "debug",
    // ключ сповіщень моніторингу може бути в шляху (/api/hooks/notify/<ключ>) — у журнал лише маска
    serializers: { req: (r: { method: string; url: string; host?: string; ip?: string; socket?: { remotePort?: number } }) => ({
      method: r.method, url: redactNotifyUrl(r.url), host: r.host, remoteAddress: r.ip, remotePort: r.socket?.remotePort }) },
  },
});
appRef = app;
feeds.start();
// вебхук реєструємо при кожному старті: адреса й секрет можуть змінитись разом із доменом чи токеном
if (telegram) {
  void (async () => {
    try {
      telegram.info.username = (await telegram.client.getMe()).username;
      if (config.PUBLIC_URL.startsWith("https://")) await telegram.client.setWebhook(`${config.PUBLIC_URL.replace(/\/$/, "")}/api/telegram/webhook`, telegram.secret);
      app.log.info({ bot: telegram.info.username }, "telegram bot ready");
    } catch (e) { app.log.warn({ err: String(e) }, "telegram bot init failed"); }
  })();
}

// MQTT-інжест: API сам є підписником брокера
const client = mqtt.connect(config.MQTT_URL, {
  username: config.MQTT_INTERNAL_USER,
  password: config.MQTT_INTERNAL_PASS,
  clientId: `api-${process.pid}`,
  reconnectPeriod: 3000,
});
const ingest: IngestDeps = {
  db, store, log: app.log,
  publish: (topic, payload, retain) => new Promise((res, rej) =>
    client.publish(topic, payload, { qos: 1, retain: !!retain }, (e) => (e ? rej(e) : res()))),
};
client.on("connect", () => {
  app.log.info({ url: config.MQTT_URL }, "mqtt connected");
  client.subscribe(["devices/+/telemetry", "devices/+/status", "devices/+/info"], { qos: 1 });
});
client.on("error", (e) => app.log.warn({ err: e.message }, "mqtt error"));
client.on("message", (topic, payload) => { void dispatch(ingest, topic, payload); });

// ретенція за тарифом: раз на добу (перший запуск через 5 хв після старту)
import { runRetention } from "./history/service.ts";
import { redactNotifyUrl } from "./routes/notify.ts";
setTimeout(() => {
  const run = () => runRetention(db).then((n) => app.log.info({ deleted: n }, "retention")).catch((e) => app.log.warn({ err: String(e) }, "retention failed"));
  const mailer = createMailer((m) => app.log.info({ mail: m }));
  const expire = () => expireSubscriptions(db).then(async (ids) => { if (ids.length) { app.log.info({ downgraded: ids }, "subscriptions expired"); await notifyExpired(db, mailer, config.PUBLIC_URL, ids); } }).catch((e) => app.log.warn({ err: String(e) }, "expire failed"));
  const remind = () => sendExpiryReminders(db, mailer, config.PUBLIC_URL).then((n) => { if (n) app.log.info({ sent: n }, "expiry reminders"); }).catch((e) => app.log.warn({ err: String(e) }, "reminders failed"));
  run(); expire(); remind(); setInterval(run, 24 * 3600_000); setInterval(expire, 3600_000); setInterval(remind, 6 * 3600_000);
}, 5 * 60_000);

// Solarman-стіки в режимі TCP-Client (config_hide.html): порт 10000, сервер опитує сам
const stickServer = startLoggerServer({ db, ingest, log: app.log }, config.LOGGER_PORT);

// Логери Anenji/SRNE: порт 8899, прозорий Modbus RTU (сервер сам майстер у лінії)
// Туди ж приходять логери EyBond / SmartESS (EASUN SMG-II): опитуємо самі й ретранслюємо в їхню хмару
if (!parseUpstream(config.EYBOND_UPSTREAM)) app.log.warn({ upstream: config.EYBOND_UPSTREAM }, "eybond: ретрансляцію в SmartESS вимкнено");
eybond = createEybond({ home: eybondHome, db, ingest, log: app.log, upstream: parseUpstream(config.EYBOND_UPSTREAM) });
anenji = startAnenjiServer({ db, ingest, log: app.log, eybond }, config.ANENJI_PORT);

// ESP32 біля інвертора, що сам рахує метрики і шле їх у JSON: той самий номер порту, але UDP
udpJson = startUdpJsonServer({ db, ingest, log: app.log, tokens: parseUdpTokens(config.UDPJSON_TOKENS) }, config.UDPJSON_PORT);

// Розумні розетки (Tuya): сценарії (мережа, заряд, сонце, споживання, час, тривога) раз на 10 с
let powerBusy = false;
const powerTimer = setInterval(() => {
  if (powerBusy) return;
  powerBusy = true;
  runPowerScenarios(db, store, app.log, { alert: async (c) => (await feeds.alertFor(c))?.active ?? null }).catch((e) => app.log.warn({ err: String(e) }, "power: такт впав")).finally(() => { powerBusy = false; });
}, 10_000);

// Модулі Felicity (IOTH2407): MQTT поверх TLS, ретрансляція в хмару Felicity, опитування раз на 10 с
let felicity: ReturnType<typeof startFelicityServer> | null = null;
if (config.FELICITY_PORT) {
  try {
    felicity = startFelicityServer({
      db, ingest, log: app.log, upstream: upstreamFactory(config.FELICITY_UPSTREAM),
      tls: loadTlsCert(config.FELICITY_TLS_CERT, config.FELICITY_TLS_KEY),
    }, config.FELICITY_PORT);
  } catch (e) {
    app.log.error({ err: String(e) }, "felicity: приймач не запущено");
  }
}

app.addHook("onClose", async () => {
  feeds.stop(); clearInterval(powerTimer); stickServer.server.close(); anenji?.server.close(); eybond?.stop(); felicity?.server.close(); client.end(true);
  await udpJson?.close(); await store.close(); await sql.end();
});

try {
  await app.listen({ port: config.API_PORT, host: "0.0.0.0" });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
