import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeTestApp, signUp, api, type TestApp } from "./helpers.ts";
import { redactNotifyUrl } from "../src/routes/notify.ts";

/** multipart/form-data вручну: inject не вміє FormData з файлами. */
function multipart(parts: { name: string; value: string | Buffer; filename?: string; type?: string }[]) {
  const boundary = "----ntf" + Math.random().toString(16).slice(2);
  const chunks: Buffer[] = [];
  for (const p of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"${p.filename ? `; filename="${p.filename}"` : ""}\r\n` +
      (p.type ? `Content-Type: ${p.type}\r\n` : "") + "\r\n"));
    chunks.push(Buffer.isBuffer(p.value) ? p.value : Buffer.from(p.value), Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

describe("сповіщення моніторингу на екран", () => {
  let t: TestApp;
  let owner: ReturnType<typeof api>, staff: ReturnType<typeof api>;
  let orgId: string, screenId: string, otherScreen: string, token: string;
  const converted: string[] = [];
  const hook = (opts: { token?: string | null; payload?: unknown; headers?: Record<string, string>; query?: string }) => t.app.inject({
    method: "POST",
    url: `/api/hooks/notify${opts.token === null ? "" : `/${opts.token ?? token}`}${opts.query ?? ""}`,
    payload: opts.payload as never, headers: opts.headers,
  });
  const sent = () => t.store.sentToScreens.splice(0);

  beforeAll(async () => {
    t = await makeTestApp({
      telegramConvert: async (b) => {
        if (b.toString() === "broken") throw new Error("ffmpeg 1: invalid data");
        converted.push(b.toString()); return Buffer.from(`mp3:${b.toString()}`);
      },
    });
    const o = await signUp(t.app, "owner@ntf.test"); owner = api(t.app, o.cookie);
    const s = await signUp(t.app, "staff@ntf.test"); staff = api(t.app, s.cookie);
    orgId = (await owner.post("/api/orgs", { name: "Провайдер" })).json().id;
    const inv = (await owner.post(`/api/orgs/${orgId}/invites`, {})).json();
    await staff.post(`/api/invites/${inv.token}/accept`);
    screenId = (await owner.post(`/api/orgs/${orgId}/screens`, { name: "NOC" })).json().id;
    const org2 = (await owner.post("/api/orgs", { name: "Інший" })).json().id;
    otherScreen = (await owner.post(`/api/orgs/${org2}/screens`, { name: "Хол" })).json().id;
  });
  afterAll(async () => { await t.close(); });

  it("ключ видає лише адмін; у списку екранів лише прапорець, без хешу", async () => {
    expect((await staff.post(`/api/orgs/${orgId}/screens/${screenId}/notify-token`)).statusCode).toBe(403);
    expect((await owner.get(`/api/orgs/${orgId}/screens/${screenId}/notify`)).json()).toEqual({ enabled: false });
    const r = (await owner.post(`/api/orgs/${orgId}/screens/${screenId}/notify-token`)).json();
    token = r.token;
    expect(token).toMatch(/^ntf_/);
    expect(r.url).toBe(`http://localhost:5173/api/hooks/notify/${token}`);
    expect((await staff.get(`/api/orgs/${orgId}/screens/${screenId}/notify`)).json()).toEqual({ enabled: true });
    const list = (await owner.get(`/api/orgs/${orgId}/screens`)).json();
    expect(list[0].notifyEnabled).toBe(true);
    expect(JSON.stringify(list)).not.toContain("notifyTokenHash");
    // чужий екран через свою організацію не ввімкнути
    expect((await owner.post(`/api/orgs/${orgId}/screens/${otherScreen}/notify-token`)).statusCode).toBe(404);
  });

  it("сире аудіо -> mp3 у /media/voice -> голосове на екран з підписом", async () => {
    sent();
    const r = await hook({ payload: Buffer.from("wav-bytes"), headers: { "content-type": "audio/wav" }, query: "?from=Zabbix" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true, kind: "voice", viewers: 0 });
    const [m] = sent();
    expect(m!.screenId).toBe(screenId);
    expect(m!.msg).toMatchObject({ type: "tg_message", kind: "voice", from: "Zabbix" });
    const url = String(m!.msg.url);
    expect(url).toMatch(/^\/media\/voice\/ntf-[\w-]+\.mp3$/);
    expect(readFileSync(join(t.mediaRoot, url.slice("/media/".length)), "utf8")).toBe("mp3:wav-bytes");
  });

  it("ключ у заголовку Bearer, JSON з текстом -> банер; підпис за замовчуванням", async () => {
    sent();
    const r = await hook({ token: null, payload: { text: "Впав комутатор на Шевченка 5" }, headers: { authorization: `Bearer ${token}` } });
    expect(r.json()).toMatchObject({ ok: true, kind: "text" });
    const [m] = sent();
    expect(m!.msg).toMatchObject({ type: "tg_message", kind: "text", text: "Впав комутатор на Шевченка 5", from: "Моніторинг" });
    expect(m!.msg.seconds).toBeGreaterThanOrEqual(15);
  });

  it("multipart: файл audio + text -> і голос, і банер", async () => {
    sent();
    const r = await hook(multipart([
      { name: "from", value: "Grafana" }, { name: "text", value: "BGP down" },
      { name: "audio", value: Buffer.from("ogg-bytes"), filename: "a.ogg", type: "audio/ogg" },
    ]));
    expect(r.statusCode).toBe(200);
    expect(r.json().kind).toBe("voice+text");
    expect(sent().map((x) => [x.msg.kind, x.msg.from])).toEqual([["voice", "Grafana"], ["text", "Grafana"]]);
  });

  it("JSON з аудіо в base64", async () => {
    sent();
    const r = await hook({ payload: { audio: Buffer.from("b64-audio").toString("base64") } });
    expect(r.json().kind).toBe("voice");
    expect(converted).toContain("b64-audio");
    expect(sent()).toHaveLength(1);
  });

  it("помилки: без ключа 401, чужий ключ 401, порожнє 400, аудіо не читається 400 — і нічого не летить на екран", async () => {
    sent();
    expect((await hook({ token: null, payload: { text: "x" } })).statusCode).toBe(401);
    expect((await hook({ token: "ntf_" + "a".repeat(32), payload: { text: "x" } })).statusCode).toBe(401);
    expect((await hook({ payload: {} })).statusCode).toBe(400);
    const bad = await hook({ payload: Buffer.from("broken"), headers: { "content-type": "application/octet-stream" } });
    expect(bad.statusCode).toBe(400); expect(bad.json().error).toBe("bad_audio");
    expect(sent()).toHaveLength(0);
  });

  it("ключ у шляху маскується для журналу запитів", () => {
    expect(redactNotifyUrl(`/api/hooks/notify/${token}?from=x`)).toBe("/api/hooks/notify/***?from=x");
    expect(redactNotifyUrl("/api/hooks/notify")).toBe("/api/hooks/notify");
  });

  it("перевипуск: старий ключ перестає діяти; вимкнення — і новий теж", async () => {
    const old = token;
    token = (await owner.post(`/api/orgs/${orgId}/screens/${screenId}/notify-token`)).json().token;
    expect((await hook({ token: old, payload: { text: "x" } })).statusCode).toBe(401);
    expect((await hook({ payload: { text: "x" } })).statusCode).toBe(200);
    expect((await staff.del(`/api/orgs/${orgId}/screens/${screenId}/notify-token`)).statusCode).toBe(403);
    expect((await owner.del(`/api/orgs/${orgId}/screens/${screenId}/notify-token`)).statusCode).toBe(204);
    expect((await hook({ payload: { text: "x" } })).statusCode).toBe(401);
    expect((await owner.get(`/api/orgs/${orgId}/screens/${screenId}/notify`)).json()).toEqual({ enabled: false });
  });

  it.runIf(existsSync("/usr/bin/ffmpeg"))("справжній ffmpeg обрізає довге аудіо до 3 хв", async () => {
    const { ffmpegToMp3 } = await import("../src/telegram/audio.ts");
    const { execFileSync } = await import("node:child_process");
    const wav = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono", "-t", "200", "-f", "wav", "pipe:1"], { maxBuffer: 64 << 20 });
    const mp3 = await ffmpegToMp3(wav);
    const dur = mp3.length * 8 / 96_000;   // CBR 96 кбіт/с
    expect(dur).toBeGreaterThan(178); expect(dur).toBeLessThan(182);
  });
});
