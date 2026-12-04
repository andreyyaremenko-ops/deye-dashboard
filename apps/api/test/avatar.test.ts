import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { existsSync } from "node:fs";
import { join as pathJoin } from "node:path";
import { makeTestApp, signUp, api, type TestApp } from "./helpers.ts";
import { AvatarHub } from "../src/avatar/hub.ts";
import { parseAgentTokens } from "../src/routes/avatar.ts";
import { sha256 } from "../src/lib/crypto.ts";
import { AVATAR_SESSION_IDLE_S } from "@deye/shared/avatar";

const AGENT_TOKEN = "agent-token-0123456789abcdef-xyz";
const agents = new Map<string, string>();
let clock = Date.now();
const hub = new AvatarHub({ now: () => clock });
let t: TestApp;
beforeAll(async () => { t = await makeTestApp({ avatarAgents: agents, avatarHub: hub }); });
afterAll(async () => { hub.close(); await t.close(); });

const avatarWidget = { id: "av", type: "avatar", x: 60, y: 10, w: 30, h: 60, props: { caption: "Поговоріть зі мною" } };

describe("розмовний аватар: QR, сесія гостя, репліка через агента", () => {
  let token: string, orgId: string, screenId: string;
  const fromAgent: any[] = [];
  let agentWs: Awaited<ReturnType<TestApp["app"]["injectWS"]>> | null = null;

  beforeAll(async () => {
    const o = await signUp(t.app, "avatar@example.com");
    const owner = api(t.app, o.cookie);
    orgId = (await owner.post("/api/orgs", { name: "Кавʼярня" })).json().id;
    const r = await owner.post(`/api/orgs/${orgId}/screens`, { name: "Зал", config: { backgroundId: null, radioUrl: null, theme: "dark", widgets: [avatarWidget] } });
    expect(r.statusCode).toBe(201);
    token = r.json().viewToken; screenId = r.json().id;
    agents.set(sha256(AGENT_TOKEN), orgId);
  });
  afterAll(() => { agentWs?.terminate(); });

  const ticketInfo = async () => (await t.app.inject({ method: "GET", url: `/api/public/screens/${token}/avatar` })).json();
  const ticketOf = (url: string) => url.split("/a/")[1]!;
  const join = (ticket: string) => t.app.inject({ method: "POST", url: "/api/public/avatar/join", payload: { ticket } });
  const nextAgentMsg = async (type: string) => {
    for (let i = 0; i < 100; i++) {
      const k = fromAgent.findIndex((m) => m.type === type);
      if (k >= 0) return fromAgent.splice(k, 1)[0];
      await new Promise((ok) => setTimeout(ok, 10));
    }
    throw new Error(`no ${type} message`);
  };

  it("токени агентів: формат orgId=токен, короткі відкидаються", () => {
    const m = parseAgentTokens(` org-1=${AGENT_TOKEN} , org-2=short, bad`);
    expect([...m.values()]).toEqual(["org-1"]);
  });

  it("без агента QR немає; агент підключився — є квиток", async () => {
    expect(await ticketInfo()).toMatchObject({ online: false, url: null });
    agentWs = await t.app.injectWS(`/ws/avatar/agent?token=${AGENT_TOKEN}`, {}, {
      onInit: (ws) => ws.on("message", (d) => fromAgent.push(JSON.parse(String(d)))),
    });
    expect(await nextAgentMsg("hello")).toEqual({ type: "hello", orgId });
    const info = await ticketInfo();
    expect(info).toMatchObject({ online: true, busy: false });
    expect(info.url).toMatch(/^http:\/\/localhost:5173\/a\/[A-Za-z0-9_-]+$/);
    // протягом хвилини QR той самий
    expect((await ticketInfo()).url).toBe(info.url);
  });

  it("екран без віджета аватара квитків не дає", async () => {
    const o = await signUp(t.app, "noavatar@example.com");
    const owner = api(t.app, o.cookie);
    const org = (await owner.post("/api/orgs", { name: "Без" })).json().id;
    const s = (await owner.post(`/api/orgs/${org}/screens`, { name: "Е" })).json();
    expect((await t.app.inject({ method: "GET", url: `/api/public/screens/${s.viewToken}/avatar` })).statusCode).toBe(404);
  });

  it("один гість на екран; квиток одноразовий; репліка йде агенту і повертає відповідь", async () => {
    const ticket = ticketOf((await ticketInfo()).url);
    const j = await join(ticket);
    expect(j.statusCode).toBe(200);
    const { sessionId, screenName } = j.json();
    expect(screenName).toBe("Зал");
    expect(t.store.sentToScreens.at(-1)).toEqual({ screenId, msg: { type: "avatar_state", state: "guest" } });
    expect((await join(ticket)).statusCode).toBe(410);                  // вже використаний
    expect(await ticketInfo()).toMatchObject({ busy: true, url: null });   // поки розмова — QR немає
    const fresh = hub.ticketFor(screenId, orgId).ticket;
    expect((await join(fresh)).statusCode).toBe(409);                    // інший гість чекає

    const audio = Buffer.alloc(4000, 7);
    const speaking = t.app.inject({ method: "POST", url: `/api/public/avatar/sessions/${sessionId}/speak`, headers: { "content-type": "audio/webm;codecs=opus" }, payload: audio });
    const u = await nextAgentMsg("utterance");
    expect(u).toMatchObject({ sessionId, screenId, mime: "audio/webm", venue: { screenName: "Зал", menu: [], energy: [] } });

    const asAgent = { authorization: `Bearer ${AGENT_TOKEN}` };
    expect((await t.app.inject({ method: "GET", url: `/api/avatar/agent/utterances/${u.id}/audio`, headers: { authorization: "Bearer wrong-token-wrong-token-wrong" } })).statusCode).toBe(401);
    const got = await t.app.inject({ method: "GET", url: `/api/avatar/agent/utterances/${u.id}/audio`, headers: asAgent });
    expect(got.rawPayload.equals(audio)).toBe(true);

    // друга репліка, поки перша без відповіді, — відмова
    expect((await t.app.inject({ method: "POST", url: `/api/public/avatar/sessions/${sessionId}/speak`, headers: { "content-type": "audio/webm" }, payload: audio })).statusCode).toBe(409);

    await t.app.inject({ method: "POST", url: `/api/avatar/agent/utterances/${u.id}/event`, headers: asAgent, payload: { kind: "transcript", text: "Що у вас є без лактози?" } });
    const mp3 = Buffer.from("ID3-fake-mp3-bytes");
    const ev = await t.app.inject({ method: "POST", url: `/api/avatar/agent/utterances/${u.id}/event`, headers: asAgent, payload: { kind: "reply", text: "Лате на вівсяному молоці.", audio: mp3.toString("base64") } });
    expect(ev.statusCode).toBe(200);

    const res = await speaking;
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ transcript: "Що у вас є без лактози?", text: "Лате на вівсяному молоці." });
    expect(body.url).toMatch(/^\/media\/voice\/avatar-.+\.mp3$/);
    expect(existsSync(pathJoin(t.mediaRoot, body.url.replace("/media/", "")))).toBe(true);
    expect(t.store.sentToScreens.at(-1)).toEqual({ screenId, msg: { type: "avatar_reply", transcript: "Що у вас є без лактози?", text: "Лате на вівсяному молоці.", url: body.url } });
  });

  it("помилка агента -> гість отримує 502; тиша довше ліміту закриває сесію і звільняє екран", async () => {
    const { sessionId } = (await join(hub.ticketFor(screenId, orgId).ticket)).json() ?? {};
    // попередня сесія ще жива -> спершу її закриває тиша
    expect(sessionId).toBeUndefined();
    clock += (AVATAR_SESSION_IDLE_S + 1) * 1000;
    hub.sweep();
    expect(await nextAgentMsg("session_end")).toMatchObject({ type: "session_end" });

    const j = await join(hub.ticketFor(screenId, orgId).ticket);
    expect(j.statusCode).toBe(200);
    const sid = j.json().sessionId;
    const speaking = t.app.inject({ method: "POST", url: `/api/public/avatar/sessions/${sid}/speak`, headers: { "content-type": "audio/mp4" }, payload: Buffer.alloc(3000, 1) });
    const u = await nextAgentMsg("utterance");
    await t.app.inject({ method: "POST", url: `/api/avatar/agent/utterances/${u.id}/event`, headers: { authorization: `Bearer ${AGENT_TOKEN}` }, payload: { kind: "error", message: "stt failed" } });
    const res = await speaking;
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toBe("agent");
    // гість пішов сам
    expect((await t.app.inject({ method: "POST", url: `/api/public/avatar/sessions/${sid}/leave` })).statusCode).toBe(200);
    expect(await ticketInfo()).toMatchObject({ online: true, busy: false });
  });

  it("агент відключився -> офлайн, нових гостей не приймає", async () => {
    agentWs!.terminate(); agentWs = null;
    for (let i = 0; i < 50 && hub.online(orgId); i++) await new Promise((ok) => setTimeout(ok, 10));
    expect(await ticketInfo()).toMatchObject({ online: false, url: null });
  });
});
