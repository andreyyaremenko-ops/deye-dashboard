import { describe, it, expect } from "vitest";
import type { AvatarVenue } from "@deye/shared/avatar";
import { systemPrompt } from "../src/prompt.ts";
import { loadConfig } from "../src/config.ts";
import { AvatarAgent } from "../src/agent.ts";
import { createProviders, type ChatMessage } from "../src/providers.ts";
import { createPlayer, parsePlayCmd } from "../src/player.ts";
import { readFileSync } from "node:fs";

const venue: AvatarVenue = {
  screenName: "Кавʼярня «Сонях»", place: "Бориспіль",
  menu: [{ section: "Кава", items: [
    { name: "Лате", price: "70 грн", volume: "300 мл", description: null, inStock: true },
    { name: "Раф", price: "85 грн", volume: null, description: "ванільний", inStock: false },
  ] }],
  energy: [{ gridDown: true, batterySoc: 74, runtime: "3 год 20 хв", pvW: 0 }],
  alert: null,
};
const env = { SERVER_URL: "https://tv.example/", AGENT_TOKEN: "t".repeat(32), OPENAI_API_KEY: "sk-test" };
const silent = { info: () => {}, warn: () => {} };

describe("агент аватара", () => {
  it("промпт: імʼя, меню з наявністю, світло й автономія, побажання закладу", () => {
    const p = systemPrompt(venue, { avatarName: "Соня", persona: "Знижка на десерти 10%", now: new Date("2026-12-04T10:00:00Z") });
    expect(p).toContain("Тебе звати Соня");
    expect(p).toContain("«Кавʼярня «Сонях»» (Бориспіль)");
    expect(p).toContain("- Лате (300 мл, 70 грн)");
    expect(p).toContain("- Раф (85 грн, немає) — ванільний");
    expect(p).toContain("світла з мережі немає, працюємо від батареї, батарея 74%, вистачить приблизно на 3 год 20 хв");
    expect(p).toContain("Знижка на десерти 10%");
    expect(systemPrompt({ ...venue, menu: [] })).toContain("Меню на цьому екрані немає");
  });

  it("конфіг: спільний ключ OpenAI, TTS за наявним ключем, помилка без обовʼязкових змінних", () => {
    const c = loadConfig(env);
    expect(c.serverUrl).toBe("https://tv.example");
    expect(c.stt.apiKey).toBe("sk-test");
    expect(c.tts).toMatchObject({ provider: "openai", model: "gpt-4o-mini-tts" });
    expect(loadConfig({ ...env, OPENAI_API_KEY: "", TTS_PROVIDER: "none" }).tts.provider).toBe("none");
    expect(() => loadConfig({ ...env, TTS_PROVIDER: "elevenlabs", ELEVENLABS_API_KEY: "k" })).toThrow(/ELEVENLABS_VOICE_ID/);
    expect(() => loadConfig({ AGENT_TOKEN: "x" })).toThrow(/SERVER_URL/);
  });

  it("репліка: аудіо -> STT -> LLM з історією сесії -> TTS -> події на сервер", async () => {
    const posted: { url: string; body: any }[] = [];
    const seen: ChatMessage[][] = [];
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      expect((init?.headers as Record<string, string>).authorization).toBe(`Bearer ${env.AGENT_TOKEN}`);
      if (url.endsWith("/audio")) return new Response(new Uint8Array([1, 2, 3]));
      posted.push({ url, body: JSON.parse(String(init?.body)) });
      return Response.json({ ok: true });
    }) as typeof fetch;
    let n = 0;
    const agent = new AvatarAgent(loadConfig(env), {
      transcribe: async (audio, mime) => { expect([...audio]).toEqual([1, 2, 3]); expect(mime).toBe("audio/webm"); return ++n === 1 ? "Скільки коштує лате?" : "А раф є?"; },
      chat: async (m) => { seen.push(m); return n === 1 ? "Лате — сімдесят гривень." : "Рафу, на жаль, зараз немає."; },
      speak: async () => Buffer.from("mp3"),
    }, silent, fakeFetch);

    const u = { type: "utterance" as const, id: "u1", sessionId: "s1", screenId: "sc", mime: "audio/webm", venue };
    expect(await agent.handle(u)).not.toBeNull();
    await agent.handle({ ...u, id: "u2" });
    expect(posted.map((p) => [p.url.replace("https://tv.example", ""), p.body.kind])).toEqual([
      ["/api/avatar/agent/utterances/u1/event", "transcript"], ["/api/avatar/agent/utterances/u1/event", "reply"],
      ["/api/avatar/agent/utterances/u2/event", "transcript"], ["/api/avatar/agent/utterances/u2/event", "reply"],
    ]);
    expect(posted[1]!.body).toEqual({ kind: "reply", text: "Лате — сімдесят гривень.", audio: Buffer.from("mp3").toString("base64") });
    // друга репліка бачить першу: історія сесії
    expect(seen[1]!.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(seen[1]![3]!.content).toBe("А раф є?");
  });

  it("збій провайдера -> подія error, агент не падає", async () => {
    const posted: any[] = [];
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/audio")) return new Response(new Uint8Array([1]));
      posted.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true });
    }) as typeof fetch;
    const agent = new AvatarAgent(loadConfig(env), { transcribe: async () => { throw new Error("STT: HTTP 429"); }, chat: async () => "", speak: async () => null }, silent, fakeFetch);
    expect(await agent.handle({ type: "utterance", id: "u3", sessionId: "s", screenId: "sc", mime: "audio/mp4", venue })).toBeNull();
    expect(posted).toEqual([{ kind: "error", message: "STT: HTTP 429" }]);
  });

  it("провайдери: OpenAI-сумісні запити STT/LLM/TTS", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input); calls.push({ url, init: init! });
      if (url.endsWith("/audio/transcriptions")) return Response.json({ text: " привіт " });
      if (url.endsWith("/chat/completions")) return Response.json({ choices: [{ message: { content: "Вітаю!" } }] });
      return new Response(new Uint8Array([9, 9]));
    }) as typeof fetch;
    const p = createProviders(loadConfig({ ...env, LLM_BASE_URL: "http://localhost:11434/v1", LLM_MODEL: "gemma3" }), f);
    expect(await p.transcribe(Buffer.from([1]), "audio/mp4;codecs=mp4a")).toBe("привіт");
    const form = calls[0]!.init.body as FormData;
    expect((form.get("file") as File).name).toBe("speech.mp4");
    expect(form.get("language")).toBe("uk");
    expect(await p.chat([{ role: "user", content: "x" }])).toBe("Вітаю!");
    expect(calls[1]!.url).toBe("http://localhost:11434/v1/chat/completions");
    expect(JSON.parse(String(calls[1]!.init.body)).model).toBe("gemma3");
    expect([...(await p.speak("Вітаю!"))!]).toEqual([9, 9]);
    expect(JSON.parse(String(calls[2]!.init.body))).toMatchObject({ input: "Вітаю!", response_format: "mp3" });
  });
});

describe("стрім-режим: локальне відтворення", () => {
  it("PLAY_CMD: {file} обовʼязковий; черга не накладає відповіді", async () => {
    expect(() => parsePlayCmd("pw-play --target avatar")).toThrow(/\{file\}/);
    const order: string[] = [];
    const play = createPlayer("pw-play --target avatar {file}", async (argv) => {
      expect(argv.slice(0, 3)).toEqual(["pw-play", "--target", "avatar"]);
      const body = readFileSync(argv[3]!, "utf8");
      order.push(`start ${body}`);
      await new Promise((ok) => setTimeout(ok, body === "a" ? 30 : 1));
      order.push(`end ${body}`);
    });
    await Promise.all([play(Buffer.from("a")), play(Buffer.from("b"))]);
    expect(order).toEqual(["start a", "end a", "start b", "end b"]);
  });

  it("агент у стрім-режимі грає відповідь локально і все одно шле файл на сервер", async () => {
    const played: string[] = [];
    const posted: any[] = [];
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/audio")) return new Response(new Uint8Array([1]));
      posted.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true });
    }) as typeof fetch;
    const agent = new AvatarAgent(loadConfig(env), { transcribe: async () => "Привіт", chat: async () => "Вітаю!", speak: async () => Buffer.from("voice") }, silent, f,
      async (mp3) => { played.push(mp3.toString()); });
    await agent.handle({ type: "utterance", id: "u9", sessionId: "s", screenId: "sc", mime: "audio/webm", venue });
    expect(played).toEqual(["voice"]);
    expect(posted.at(-1)).toMatchObject({ kind: "reply", audio: Buffer.from("voice").toString("base64") });
  });
});
