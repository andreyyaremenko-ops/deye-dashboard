import Fastify, { type FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { ZodError } from "zod";
import type { Auth } from "./auth/create-auth.ts";
import { authPlugin } from "./auth/plugin.ts";
import { HttpError } from "./lib/errors.ts";
import { registerRoutes } from "./routes/index.ts";
import { registerWs } from "./ws.ts";
import type { StateStore } from "./state/store.ts";
import type { MonoClient } from "./billing/mono.ts";
import type { FeedHub } from "./feeds/hub.ts";

export interface AppDeps {
  db: PgDatabase<any, any, any>;
  auth: Auth;
  store: StateStore;
  publicUrl: string;
  mqttInternalUser: string;
  mqttInternalPass: string;
  /** пароль ffmpeg усередині MediaMTX (прямі трансляції); порожньо — лише браузер і екрани */
  liveInternalPass?: string;
  /** чи йде трансляція зараз (API MediaMTX); без нього — завжди «не в ефірі» */
  liveOnline?: import("./live/status.ts").LiveOnline;
  /** телеграм-бот закладів (TELEGRAM_BOT_TOKEN); без нього вебхук відповідає 401, кабінет пише «не налаштовано» */
  telegram?: import("./telegram/client.ts").TelegramBot | null;
  /** перекодування голосових Telegram у MP3 (типово ffmpeg; тести підміняють) */
  telegramConvert?: import("./telegram/audio.ts").AudioConverter;
  /** як часто бот перевіряє, чи фон із Telegram оброблено (тести прискорюють) */
  telegramBgPollMs?: number;
  mediaRoot: string;
  /** куди скрипт налаштування перемикає модулі Felicity (FELICITY_PUBLIC_HOST, інакше домен PUBLIC_URL) */
  felicity?: { host: string; port: number } | null;
  mono?: MonoClient | null;
  /** погода/тривоги; без нього екрани отримують feeds = null */
  feeds?: FeedHub | null;
  alertsWebhookSecret?: string | null;
  /** провайдери генерації фото, для яких на сервері є ключ (xai, openai) */
  imageProviders?: string[];
  /** перевірка радіостріму при додаванні власної станції (тести підміняють) */
  radioProbe?: (url: string) => Promise<import("./radio/probe.ts").ProbeResult>;
  /** запит на радіостанцію: перевірка CORS і проксі стріму для віджета спектра (тести підміняють) */
  radioFetch?: typeof fetch;
  /** клієнт до NVR закладу (тести підміняють на заглушку) */
  nvr?: import("./nvr/client.ts").NvrClient;
  /** запит на NVR для проксі стріму (тести підміняють) */
  nvrFetch?: typeof fetch;
  /** Клієнт хмари Tuya (розумні розетки); у тестах — підробка без мережі. */
  tuya?: import("./power/service.ts").TuyaFactory;
  /** живі сесії з інверторами Anenji (порт 8899) — для адмінки; у тестах і мок-режимі немає */
  anenjiSessions?: () => import("./anenji/session.ts").SessionInfo[];
  /** живі логери EyBond / SmartESS (EASUN) */
  /** адреса, яку записуємо в логер EyBond назавжди; без неї — домен PUBLIC_URL і 8899 */
  eybondHome?: { host: string; port: number };
  /** розірвати зʼєднання логера, щоб він перепідключився (повернення на SmartESS) */
  eybondKick?: (deviceId: string) => void;
  eybondSessions?: () => import("./eybond/session.ts").EybondSessionInfo[];
  /** пристрої, що шлють готові метрики в JSON по UDP — для адмінки */
  udpSenders?: () => import("./udpjson/server.ts").UdpSenderInfo[];
  /** голосовий асистент на LiveKit; null — не налаштовано, віджет показує «недоступний» */
  assistant?: { livekit: import("./assistant/livekit.ts").LivekitOps; internalSecret: string; fetch?: typeof fetch; callTool?: typeof import("./assistant/tools.ts").callHttpTool } | null;
  /** розмовний аватар: sha256(токен агента) -> orgId (AVATAR_AGENT_TOKENS); порожньо — агентів немає, QR не показується */
  avatarAgents?: Map<string, string>;
  /** стан аватара в памʼяті (тести підміняють, щоб керувати часом) */
  avatarHub?: import("./avatar/hub.ts").AvatarHub;
  /** геокодер для кабінету (Open-Meteo) */
  geocodeBase?: string;
  logger?: boolean | object;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: deps.logger ?? false, trustProxy: true });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.code ?? "error", message: err.message });
    if (err instanceof ZodError) return reply.code(400).send({ error: "validation", message: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? "internal" : "error", message: status >= 500 ? "Internal error" : (err as Error).message });
  });

  await app.register(rateLimit, { global: false });
  await app.register(multipart);
  await app.register(authPlugin, { auth: deps.auth });
  await registerWs(app, deps);
  await registerRoutes(app, deps);
  return app;
}
