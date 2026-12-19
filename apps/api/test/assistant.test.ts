import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestApp, signUp, api, type TestApp } from "./helpers.ts";
import { AssistantHub } from "../src/assistant/hub.ts";
import { callHttpTool, cleanArgs, isPublicIp } from "../src/assistant/tools.ts";
import { livekitOps } from "../src/assistant/livekit.ts";
import { assistantSessions, telegramLinks } from "../src/db/schema.ts";
import { assistantCostMicros, assistantInputSchema, ASSISTANT_PRICING, ASSISTANT_PROVIDERS, type AssistantHttpTool } from "@deye/shared/assistant";

const SECRET = "assistant-internal-secret-0123456789";
const opened: string[] = [], closed: string[] = [], tg: { to: number; text: string }[] = [], toolCalls: { tool: AssistantHttpTool; args: unknown }[] = [];
let roomFails = false;
const livekit = {
  publicUrl: "wss://example.test/livekit",
  openRoom: async (r: string) => { if (roomFails) throw new Error("down"); opened.push(r); },
  guestToken: async (r: string) => `guest:${r}`, tvToken: async (r: string) => `tv:${r}`, closeRoom: async (r: string) => { closed.push(r); },
};
let t: TestApp;
beforeAll(async () => {
  t = await makeTestApp({
    assistant: { livekit, internalSecret: SECRET,
      fetch: (async (_u: string, o: RequestInit) => new Response("{}", { status: String((o.headers as Record<string, string>).authorization).includes("bad") ? 401 : 200 })) as typeof fetch,
      callTool: async (tool, args) => { toolCalls.push({ tool, args }); return "вільно о 15:00"; } },
    telegram: { secret: "s", info: { username: null }, client: { setWebhook: async () => {}, sendMessage: async (to: number, text: string) => { tg.push({ to, text }); return { message_id: 1 }; } } as never },
  });
});
afterAll(() => t.close());

const KEY = "sk-test-0123456789abcdefghijWXYZ";
const tool = { name: "check_slots", description: "Вільні години", method: "GET", url: "https://crm.example.com/slots", params: [{ name: "date", type: "string", description: "", required: true }], auth: "Bearer crm-secret" };
const body = { name: "Рецепція", provider: "openai", model: "gpt-realtime-2.1", voice: "marin", prompt: "Години: 9–18", greeting: "Вітаю!", builtins: ["get_menu", "notify_staff", "show_on_screen"], tools: [tool], sound: "tv", maxMinutes: 5, dailyMinutes: 10, enabled: true };

describe("голосовий асистент", () => {
  let owner: ReturnType<typeof api>, orgId: string, id: string, token: string, screenId: string;
  const pub = (url: string, payload?: unknown) => t.app.inject({ method: payload === undefined ? "GET" : "POST", url, payload: payload as never });
  const internal = (sid: string, path = "", payload?: unknown, auth = SECRET, ip = "172.20.0.5") =>
    t.app.inject({ method: payload === undefined ? "GET" : "POST", url: `/internal/assistant/sessions/${sid}${path}`, headers: { authorization: `Bearer ${auth}` }, remoteAddress: ip, payload: payload as never });
  const tv = async () => (await pub(`/api/public/screens/${token}/assistant/${id}`)).json();
  const ticket = async () => (await tv()).url.split("/t/")[1] as string;
  const join = (x: string) => pub("/api/public/assistant/join", { ticket: x });

  beforeAll(async () => {
    owner = api(t.app, (await signUp(t.app, "assist@example.com")).cookie);
    orgId = (await owner.post("/api/orgs", { name: "Салон" })).json().id;
  });

  it("ключ: перевіряється, зберігається і назад не віддається", async () => {
    expect((await owner.put(`/api/orgs/${orgId}/ai-keys/openai`, { key: "sk-bad-0123456789abcdefghij" })).statusCode).toBe(400);
    const r = await owner.put(`/api/orgs/${orgId}/ai-keys/openai`, { key: KEY });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain(KEY);
    expect(r.json().find((k: any) => k.provider === "openai").hint).toBe("…WXYZ");
  });

  it("секрет тула не віддається; без змін — лишається, для іншої адреси — губиться", async () => {
    const c = await owner.post(`/api/orgs/${orgId}/assistants`, body);
    expect(c.statusCode).toBe(201);
    id = c.json().id;
    const g = await owner.get(`/api/orgs/${orgId}/assistants`);
    expect(g.body).not.toContain("crm-secret");
    expect(g.json().items[0].tools[0]).toMatchObject({ auth: null, hasAuth: true });
    const moved = await owner.put(`/api/orgs/${orgId}/assistants/${id}`, { ...body, tools: [{ ...tool, url: "https://evil.example.org/x", auth: null }] });
    expect(moved.json().tools[0].hasAuth).toBe(false);
    await owner.put(`/api/orgs/${orgId}/assistants/${id}`, body);
    expect((await owner.put(`/api/orgs/${orgId}/assistants/${id}`, { ...body, tools: [{ ...tool, auth: null }] })).json().tools[0].hasAuth).toBe(true);
  });

  it("чужа організація не бачить і не міняє", async () => {
    const other = api(t.app, (await signUp(t.app, "assist2@example.com")).cookie);
    const org2 = (await other.post("/api/orgs", { name: "Інші" })).json().id;
    for (const r of [await other.get(`/api/orgs/${orgId}/ai-keys`), await other.get(`/api/orgs/${orgId}/assistants`), await other.put(`/api/orgs/${orgId}/assistants/${id}`, body)]) expect([403, 404]).toContain(r.statusCode);
    expect((await other.put(`/api/orgs/${org2}/assistants/${id}`, body)).statusCode).toBe(404);
    // і не підключить чужого асистента до свого екрана
    const s = (await other.post(`/api/orgs/${org2}/screens`, { name: "x", config: { backgroundId: null, radioUrl: null, theme: "dark", widgets: [{ id: "a", type: "assistant", x: 0, y: 0, w: 30, h: 60, props: { assistantId: id } }] } })).json();
    expect((await pub(`/api/public/screens/${s.viewToken}/assistant/${id}`)).json()).toMatchObject({ state: "off", url: null });
  });

  it("QR -> розмова: квиток одноразовий, друга людина чекає, ТБ отримує кімнату", async () => {
    const s = await owner.post(`/api/orgs/${orgId}/screens`, { name: "Хол", config: { backgroundId: null, radioUrl: null, theme: "dark", widgets: [], scenes: [
      { id: "s1", widgets: [{ id: "a", type: "assistant", x: 0, y: 0, w: 30, h: 60, props: { assistantId: id } }, { id: "map", type: "web", x: 0, y: 0, w: 30, h: 60, props: { url: "https://map.example.com", agentName: "Карта тривог" } }] },
      { id: "s2", widgets: [{ id: "cam", type: "camera", x: 0, y: 0, w: 30, h: 60, props: { cameras: ["c1", "c2"], names: ["Зал", "Двір"] } }] },
      { id: "s3", enabled: false, widgets: [{ id: "off-hidden", type: "web", x: 0, y: 0, w: 30, h: 60, props: { url: "https://secret.example.com" } }, { id: "off-named", type: "battery", x: 0, y: 0, w: 30, h: 60, props: { agentName: "Батареї" } }] }] } });
    token = s.json().viewToken; screenId = s.json().id;
    const x = await ticket();
    expect((await pub(`/api/public/assistant/tickets/${x}`)).json()).toMatchObject({ name: "Рецепція", sound: "tv" });
    const [a, b] = await Promise.all([join(x), join(x)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 410]);
    const { sid, token: guest } = (a.statusCode === 200 ? a : b).json();
    expect(guest).toBe(`guest:${sid}`);
    expect(opened).toContain(sid);
    expect((await join(x)).statusCode).toBe(410);
    expect(await tv()).toMatchObject({ state: "live", url: null, room: { sid, token: `tv:${sid}` } });
    expect(t.store.sentToScreens.at(-1)).toMatchObject({ screenId, msg: { type: "assistant", assistantId: id } });

    // агент: лише з docker-мережі й із секретом
    expect((await internal(sid, "", undefined, "wrong")).statusCode).toBe(401);
    expect((await internal(sid, "", undefined, SECRET, "8.8.8.8")).statusCode).toBe(403);
    const cfg = (await internal(sid)).json();
    expect(cfg).toMatchObject({ provider: "openai", apiKey: KEY, voice: "marin" });
    expect(cfg.instructions).toContain("Години: 9–18");
    expect(cfg.tools.map((z: any) => z.name)).toEqual(["get_menu", "notify_staff", "show_on_screen", "check_slots"]);
    const show = cfg.tools.find((z: any) => z.name === "show_on_screen");
    expect(show.parameters.properties.items.items.enum).toEqual(["map", "cam", "cam#0", "cam#1", "off-named"]);
    expect(show.description).toContain("map — Карта тривог");
    expect(show.description).not.toContain("secret");
    expect(JSON.stringify(cfg)).not.toContain("crm-secret");

    const call = async (name: string, args = {}) => (await internal(sid, "/tool", { name, args })).json().result as string;
    expect(await call("get_menu")).toMatch(/меню немає/);
    expect(await call("get_station")).toMatch(/такого тула немає/);      // не ввімкнений у налаштуваннях
    expect(await call("show_on_screen", { items: ["cam#1"] })).toBe("На екрані: Камера «Двір»");
    expect(t.store.sentToScreens.at(-1)).toMatchObject({ msg: { live: true, show: ["cam#1"] } });
    expect((await tv()).room.show).toEqual(["cam#1"]);
    expect(await call("show_on_screen", { items: ["off-hidden"] })).toMatch(/немає/);
    expect((await tv()).room.show).toEqual(["cam#1"]);
    expect(await call("show_on_screen", { items: [] })).toBe("З екрана прибрано");
    expect(await call("check_slots", { date: "2026-12-20" })).toBe("вільно о 15:00");
    expect(toolCalls[0]!.tool.auth).toBe("Bearer crm-secret");
    expect(await call("notify_staff", { message: "Олена, 067…" })).toMatch(/не привʼязано/);
    await t.db.insert(telegramLinks).values({ orgId, tgUserId: 77, tgName: "Адмін" });
    for (let i = 0; i < 3; i++) expect(await call("notify_staff", { message: "Олена просить дзвінок" })).toBe("Надіслано персоналу");
    expect(await call("notify_staff", { message: "ще" })).toMatch(/кілька разів/);
    expect(tg).toHaveLength(3);

    expect((await internal(sid, "/usage", { inputTextTokens: 1000 }, "wrong")).statusCode).toBe(401);
    expect((await internal(sid, "/usage", { type: "llm_usage", inputTextTokens: 1000, inputCachedTextTokens: 500, inputAudioTokens: 1000, outputAudioTokens: 1000 })).statusCode).toBe(200);
    expect((await internal(sid, "/end", { reason: "done" })).statusCode).toBe(200);
    // запізнілі токени після кінця ще враховуються, а менші за вже записані — ні
    await internal(sid, "/usage", { inputTextTokens: 10, outputAudioTokens: 2000 });
    const seen = (await owner.get(`/api/orgs/${orgId}/assistants`)).json();
    const want = 500 * 4 + 500 * 0.4 + 1000 * 32 + 2000 * 64;
    expect(seen.recent[0]).toMatchObject({ reason: "done", model: "gpt-realtime-2.1" });
    expect(seen.recent[0].costMicros).toBeGreaterThanOrEqual(want);
    expect(seen.recent[0].costMicros).toBeLessThan(want + 1000);       // + секунди розпізнавання
    expect(seen.items[0].cost.monthMicros).toBe(seen.recent[0].costMicros);
    expect(closed).toContain(sid);
    expect((await internal(sid)).statusCode).toBe(404);
    expect((await tv()).state).toBe("ready");
  });

  it("LiveKit недоступний — 503, і місце звільняється", async () => {
    roomFails = true;
    expect((await join(await ticket())).statusCode).toBe(503);
    roomFails = false;
    expect((await tv()).state).toBe("ready");
  });

  it("денний ліміт і вимкнення ховають QR", async () => {
    const [row] = await t.db.insert(assistantSessions).values({ assistantId: id, seconds: 590 }).returning();
    expect((await tv()).state).toBe("off");
    await t.db.delete(assistantSessions).where(eq(assistantSessions.id, row!.id));
    expect((await tv()).state).toBe("ready");
    await owner.put(`/api/orgs/${orgId}/assistants/${id}`, { ...body, enabled: false });
    expect((await tv()).state).toBe("off");
  });

  it("асистент, якого немає на екрані, не віддається", async () => {
    const c = (await owner.post(`/api/orgs/${orgId}/assistants`, body)).json();
    expect((await pub(`/api/public/screens/${token}/assistant/${c.id}`)).statusCode).toBe(404);
  });
});

it("вартість: кеш дешевший, xAI — за хвилинами, невідома модель — null; ціна є для кожної моделі каталогу", () => {
  const u = { inputTextTokens: 0, inputCachedTextTokens: 0, inputAudioTokens: 1_000_000, inputCachedAudioTokens: 1_000_000, outputTextTokens: 0, outputAudioTokens: 0 };
  expect(assistantCostMicros("gpt-realtime-2.1", u, 0)).toBe(400_000);
  expect(assistantCostMicros("gpt-realtime-2.1", null, 60)).toBeNull();
  expect(assistantCostMicros("grok-voice-latest", null, 90)).toBe(120_000);
  expect(assistantCostMicros("щось", u, 60)).toBeNull();
  for (const p of Object.values(ASSISTANT_PROVIDERS)) for (const [m] of p.models) expect(ASSISTANT_PRICING[m], m).toBeDefined();
});

describe("хаб", () => {
  it("квиток міняється, старий ще живе; розмова понад ліміт закінчується", () => {
    let now = 1_000_000; const over = vi.fn();
    const h = new AssistantHub({ now: () => now, onExpire: over });
    const p = { screenId: "s", assistantId: "a", orgId: "o" };
    const a = h.ticketFor(p);
    now += 61_000;
    expect(h.ticketFor(p).ticket).not.toBe(a.ticket);
    expect(h.peek(a.ticket)).not.toBeNull();
    now += 120_000;
    expect(h.peek(a.ticket)).toBeNull();
    const b = h.ticketFor(p); expect(h.reserve(b)).toBe(true);
    expect(h.reserve(h.ticketFor(p))).toBe(false);      // інший QR, але місце вже зайняте
    h.start(p, "r", 60); now += 70_000; h.sweep(); expect(over).not.toHaveBeenCalled();
    now += 10_000; h.sweep(); expect(over).toHaveBeenCalledOnce();
    h.close();
  });
});

describe("HTTP-тули: лише публічні адреси", () => {
  const mk = (url: string): AssistantHttpTool => ({ name: "x_y", description: "опис", method: "GET", url, params: [], auth: null });
  it("приватні й особливі адреси — ні", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.2", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:a00:1::", "2001:0:1::", "2001::1", "не ip"]) expect(isPublicIp(ip), ip).toBe(false);
    for (const ip of ["8.8.8.8", "193.242.161.21", "2606:4700::1111", "2001:4860:4860::8888"]) expect(isPublicIp(ip), ip).toBe(true);
  });
  it("запит на внутрішню адресу відхиляється до зʼєднання, у тому числі через DNS і в десятковому записі", async () => {
    for (const u of ["https://127.0.0.1/", "https://[::1]/", "https://2130706433/", "https://localhost:5432/"]) await expect((async () => callHttpTool(mk(u), {}))(), u).rejects.toThrow(/не публічна/);
    expect(assistantInputSchema.safeParse({ ...body, tools: [{ ...tool, url: "http://crm.example.com" }] }).success).toBe(false);
  });
  it("аргументи: лише оголошені, з типами", () => {
    const tl = { ...mk("https://a.b"), params: [{ name: "n_1", type: "number" as const, description: "", required: true }, { name: "ok", type: "boolean" as const, description: "", required: false }] };
    expect(cleanArgs(tl, { n_1: "5", extra: "x" })).toEqual({ n_1: 5 });
    expect(() => cleanArgs(tl, {})).toThrow(/n_1/);
    expect(() => cleanArgs(tl, { n_1: "abc" })).toThrow(/числом/);
  });
});

it("токени LiveKit: гість може лише мікрофон, ТБ не публікує", async () => {
  const ops = livekitOps({ key: "k", secret: "s".repeat(32), internalUrl: "http://x", publicUrl: "ws://x" });
  const claims = (j: string) => JSON.parse(Buffer.from(j.split(".")[1]!, "base64url").toString()).video;
  expect(claims(await ops.guestToken("as-1", 60))).toMatchObject({ room: "as-1", roomJoin: true, canPublish: true, canPublishSources: ["microphone"] });
  expect(claims(await ops.tvToken("as-1", 60))).toMatchObject({ room: "as-1", canPublish: false, canPublishData: false });
});
