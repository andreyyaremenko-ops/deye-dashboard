/**
 * Три кроки розмови. Усі — через fetch без SDK: OpenAI-сумісні API однакові в OpenAI, xAI, Ollama, speaches.
 */
import type { AgentConfig } from "./config.ts";

export interface ChatMessage { role: "system" | "user" | "assistant"; content: string }
export interface Providers {
  transcribe(audio: Buffer, mime: string): Promise<string>;
  chat(messages: ChatMessage[]): Promise<string>;
  /** mp3 або null, якщо голосу немає (TTS_PROVIDER=none) */
  speak(text: string): Promise<Buffer | null>;
}

const EXT: Record<string, string> = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "mp4", "audio/x-m4a": "m4a", "audio/aac": "m4a", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav" };

async function ok(r: Response, what: string) {
  if (r.ok) return r;
  const body = (await r.text().catch(() => "")).slice(0, 300);
  throw new Error(`${what}: HTTP ${r.status} ${body}`);
}
const auth = (key: string): Record<string, string> => (key ? { authorization: `Bearer ${key}` } : {});

export function createProviders(cfg: AgentConfig, f: typeof fetch = fetch): Providers {
  return {
    async transcribe(audio, mime) {
      const form = new FormData();
      const type = mime.split(";")[0]!.trim();
      form.append("file", new Blob([new Uint8Array(audio)], { type }), `speech.${EXT[type] ?? "webm"}`);
      form.append("model", cfg.stt.model);
      if (cfg.stt.language) form.append("language", cfg.stt.language);
      form.append("response_format", "json");
      const r = await ok(await f(`${cfg.stt.baseUrl}/audio/transcriptions`, { method: "POST", headers: auth(cfg.stt.apiKey), body: form, signal: AbortSignal.timeout(30_000) }), "STT");
      const j = (await r.json()) as { text?: string };
      return (j.text ?? "").trim();
    },

    async chat(messages) {
      const r = await ok(await f(`${cfg.llm.baseUrl}/chat/completions`, {
        method: "POST", headers: { ...auth(cfg.llm.apiKey), "content-type": "application/json" },
        body: JSON.stringify({ model: cfg.llm.model, messages, max_tokens: cfg.llm.maxTokens, temperature: cfg.llm.temperature }),
        signal: AbortSignal.timeout(30_000),
      }), "LLM");
      const j = (await r.json()) as { choices?: { message?: { content?: string } }[] };
      return (j.choices?.[0]?.message?.content ?? "").trim();
    },

    async speak(text) {
      const t = cfg.tts;
      if (t.provider === "none" || !text) return null;
      if (t.provider === "elevenlabs") {
        const r = await ok(await f(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(t.voiceId)}?output_format=mp3_44100_128`, {
          method: "POST", headers: { "xi-api-key": t.apiKey, "content-type": "application/json", accept: "audio/mpeg" },
          body: JSON.stringify({ text, model_id: t.model }), signal: AbortSignal.timeout(30_000),
        }), "TTS ElevenLabs");
        return Buffer.from(await r.arrayBuffer());
      }
      const r = await ok(await f(`${t.baseUrl}/audio/speech`, {
        method: "POST", headers: { ...auth(t.apiKey), "content-type": "application/json" },
        body: JSON.stringify({ model: t.model, voice: t.voice, input: text, response_format: "mp3" }), signal: AbortSignal.timeout(30_000),
      }), "TTS");
      return Buffer.from(await r.arrayBuffer());
    },
  };
}
