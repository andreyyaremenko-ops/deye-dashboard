import { z } from "zod";

const schema = z.object({
  DATABASE_URL: z.string().default("postgres://deye:deye@localhost:5432/deye"),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  MQTT_URL: z.string().default("mqtt://localhost:1883"),
  MQTT_INTERNAL_USER: z.string().default("api"),
  MQTT_INTERNAL_PASS: z.string().default(""),
  LIVE_INTERNAL_PASS: z.string().default(""),
  LIVEKIT_API_KEY: z.string().default(""),          // голосовий асистент: пара ключів сервера LiveKit; порожньо — вимкнено
  LIVEKIT_API_SECRET: z.string().default(""),
  LIVEKIT_INTERNAL_URL: z.string().default("http://livekit:7880"),
  LIVEKIT_PUBLIC_URL: z.string().optional(),        // куди йдуть телефон і ТБ; порожньо — PUBLIC_URL/livekit
  LIVE_MTX_API: z.string().default("http://mediamtx:9997"),   // API MediaMTX у docker-мережі: статус трансляцій
  TELEGRAM_BOT_TOKEN: z.string().optional(),               // бот закладів (@BotFather); вебхук — PUBLIC_URL/api/telegram/webhook     // ffmpeg усередині MediaMTX (deploy/mediamtx): порожньо — внутрішній вхід вимкнено
  API_PORT: z.coerce.number().default(3000),
  MEDIA_ROOT: z.string().default("/media"),
  LOGGER_PORT: z.coerce.number().default(10000),
  ANENJI_PORT: z.coerce.number().default(8899),   // логери Anenji/SRNE: прозорий Modbus RTU (TCP)
  EYBOND_PORT: z.coerce.number().default(18899),    // логери EyBond / SmartESS (EASUN); 0 — вимкнено
  EYBOND_UPSTREAM: z.string().default("dtu_ess.eybond.com:18899"),  // їхня хмара, щоб SmartESS працював; off — без ретрансляції
  UDPJSON_PORT: z.coerce.number().default(8899),  // ESP32 з готовими метриками в JSON (UDP)
  UDPJSON_TOKENS: z.string().default(""),          // партнери, що ретранслюють метрики по UDP: "імʼя=токен,імʼя2=токен2"
  FELICITY_PORT: z.coerce.number().default(18883),  // модулі Felicity IOTH2407: MQTT поверх TLS; 0 — вимкнено
  FELICITY_UPSTREAM: z.string().default("mq.felicitysolar.com:8883"), // хмара Felicity для FSolar; "off" — без ретрансляції
  FELICITY_PUBLIC_HOST: z.string().optional(),      // адреса, яку скрипт прописує в модуль (IP сервера); порожньо — домен PUBLIC_URL
  FELICITY_TLS_CERT: z.string().optional(),         // PEM; без них — самопідписаний при старті (openssl)
  FELICITY_TLS_KEY: z.string().optional(),
  MONO_TOKEN: z.string().optional(),                       // токен monobank acquiring (тестовий з api.monobank.ua або бойовий)
  MONO_API: z.string().default("https://api.monobank.ua"),
  ALERTS_API_KEY: z.string().optional(),                   // api.ukrainealarm.com: офіційне джерело тривог
  ALERTS_API: z.string().default("https://api.ukrainealarm.com"),
  ALERTS_URL: z.string().default("https://ubilling.net.ua/aerialalerts/?json=true"), // "off" — вимкнути тривоги
  // ключі AI використовує воркер; API лише знає, які провайдери доступні (для вибору в кабінеті)
  XAI_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  AVATAR_AGENT_TOKENS: z.string().default(""),          // агенти розмовного аватара на ноутах закладів: "orgId=токен,orgId2=токен2"
  PUBLIC_URL: z.string().default("http://localhost:5173"),
  BETTER_AUTH_SECRET: z.string().default("dev-secret-change-me-please-32-bytes"),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  MAIL_FROM: z.string().default("SunHunter TV <no-reply@sun-hunter.men>"),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
});

export const config = schema.parse(process.env);
export type Config = typeof config;
