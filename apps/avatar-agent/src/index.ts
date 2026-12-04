/** Запуск: `pnpm start` у apps/avatar-agent (налаштування — .env, див. .env.example). */
import { loadConfig } from "./config.ts";
import { createProviders } from "./providers.ts";
import { AvatarAgent } from "./agent.ts";
import { createPlayer } from "./player.ts";

const ts = () => new Date().toLocaleTimeString("uk-UA");
const log = {
  info: (m: string, extra?: unknown) => console.log(`[${ts()}] ${m}`, extra ?? ""),
  warn: (m: string, extra?: unknown) => console.warn(`[${ts()}] ⚠ ${m}`, extra ?? ""),
};

let cfg;
try { cfg = loadConfig(); }
catch (e) { console.error((e as Error).message); process.exit(1); }

let play = null;
try { play = cfg.playCmd ? createPlayer(cfg.playCmd) : null; }
catch (e) { console.error((e as Error).message); process.exit(1); }
log.info(`сервер ${cfg.serverUrl} · STT ${cfg.stt.model} · LLM ${cfg.llm.model} · TTS ${cfg.tts.provider} · ${play ? `стрім-режим: ${cfg.playCmd}` : "голос файлом на ТБ"}`);
const agent = new AvatarAgent(cfg, createProviders(cfg), log, fetch, play);
agent.start();
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { agent.stop(); process.exit(0); });
