/**
 * Налаштування агента — зі змінних середовища (файл .env поруч підхоплюється скриптом start).
 * Кожен етап (STT, LLM, TTS) — OpenAI-сумісне API або свій провайдер, щоб без змін коду перейти на локальні моделі
 * на RTX: Whisper (speaches / faster-whisper-server), Ollama, тощо.
 */
export interface AgentConfig {
  serverUrl: string;
  agentToken: string;
  avatarName: string;
  /** додаткові вказівки від закладу: тон, акції, чого не казати */
  persona: string;
  /** стрім-режим: команда локального відтворення відповіді (PLAY_CMD), null — голос лише файлом на ТБ */
  playCmd: string | null;
  stt: { baseUrl: string; apiKey: string; model: string; language: string };
  llm: { baseUrl: string; apiKey: string; model: string; maxTokens: number; temperature: number };
  tts:
    | { provider: "elevenlabs"; apiKey: string; voiceId: string; model: string }
    | { provider: "openai"; baseUrl: string; apiKey: string; model: string; voice: string }
    | { provider: "none" };
}

type Env = Record<string, string | undefined>;

export function loadConfig(env: Env = process.env): AgentConfig {
  const need = (k: string) => {
    const v = env[k]?.trim();
    if (!v) throw new Error(`Не задано ${k} (див. .env.example)`);
    return v;
  };
  const openaiKey = env.OPENAI_API_KEY?.trim() ?? "";
  const provider = (env.TTS_PROVIDER ?? (env.ELEVENLABS_API_KEY ? "elevenlabs" : openaiKey ? "openai" : "none")).trim();
  let tts: AgentConfig["tts"];
  if (provider === "elevenlabs") tts = { provider, apiKey: need("ELEVENLABS_API_KEY"), voiceId: need("ELEVENLABS_VOICE_ID"), model: env.ELEVENLABS_MODEL ?? "eleven_multilingual_v2" };
  else if (provider === "openai") tts = { provider, baseUrl: env.TTS_BASE_URL ?? "https://api.openai.com/v1", apiKey: env.TTS_API_KEY ?? openaiKey, model: env.TTS_MODEL ?? "gpt-4o-mini-tts", voice: env.TTS_VOICE ?? "nova" };
  else if (provider === "none") tts = { provider };
  else throw new Error(`TTS_PROVIDER: невідомий провайдер «${provider}» (elevenlabs | openai | none)`);

  return {
    serverUrl: need("SERVER_URL").replace(/\/$/, ""),
    agentToken: need("AGENT_TOKEN"),
    avatarName: env.AVATAR_NAME?.trim() ?? "",
    persona: env.AVATAR_PERSONA?.trim() ?? "",
    playCmd: env.PLAY_CMD?.trim() || null,
    stt: { baseUrl: env.STT_BASE_URL ?? "https://api.openai.com/v1", apiKey: env.STT_API_KEY ?? openaiKey, model: env.STT_MODEL ?? "gpt-4o-transcribe", language: env.STT_LANGUAGE ?? "uk" },
    llm: {
      baseUrl: env.LLM_BASE_URL ?? "https://api.openai.com/v1", apiKey: env.LLM_API_KEY ?? openaiKey, model: env.LLM_MODEL ?? "gpt-4o-mini",
      maxTokens: Number(env.LLM_MAX_TOKENS ?? 300), temperature: Number(env.LLM_TEMPERATURE ?? 0.6),
    },
    tts,
  };
}
