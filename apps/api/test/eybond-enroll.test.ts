/** EASUN однією командою: токен -> привʼязка -> логер приходить -> сервер записує постійну адресу; повернення на SmartESS. */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import net from "node:net";
import { eq } from "drizzle-orm";
import { api, makeTestApp, signUp, type TestApp } from "./helpers.ts";
import { devices, eybondLinks } from "../src/db/schema.ts";
import { startAnenjiServer } from "../src/anenji/server.ts";
import { buildRtuReadReply } from "../src/anenji/rtu.ts";
import { createEybond } from "../src/eybond/server.ts";
import { eybFrame, takeEyb } from "../src/eybond/link.ts";
import { eybondDeviceId } from "../src/eybond/session.ts";

const PN = "E50000000000000011", PN2 = "E50000000000000012", FACTORY = "dtu_ess.eybond.com,18899,TCP", HOME = "localhost,8899,TCP";
const until = async (f: () => unknown, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } throw new Error("не дочекались"); };

/** Логер із памʼяттю: нова адреса діє лише після перезапуску; без нашої адреси сам до нас не йде. */
class Dongle {
  flash = FACTORY; running = FACTORY; refuse = false; writes: string[] = []; restarts = 0; stopped = false;
  sock: net.Socket | null = null;
  private port: number; private pn: string;
  constructor(port: number, pn: string) { this.port = port; this.pn = pn; }
  /** UDP set>server */
  redirect() { this.sock?.destroy(); this.connect(); }
  connect() {
    const s = net.connect(this.port, "127.0.0.1"); this.sock = s; s.on("error", () => {});
    s.on("close", () => { if (this.sock === s && !this.stopped && this.running === HOME) setTimeout(() => this.connect(), 30); });
    s.on("data", (d) => {
      if (d.toString("latin1").startsWith("AT+DTUPN?")) { s.write(`AT+DTUPN:${this.pn}\r\n`); return; }
      if (d.length === 8 && d[0] === 1) { s.write(buildRtuReadReply(1, Array.from({ length: d.readUInt16BE(4) }, () => 520))); return; }
      const f = takeEyb(d)?.frame; if (!f) return;
      if (f.fc === 1) s.write(eybFrame(f.tid, 0x0102, 255, 1, Buffer.from(this.pn)));
      const p = f.payload[0]!;
      if (f.fc === 2) s.write(eybFrame(f.tid, 1, 255, 2, Buffer.concat([Buffer.from([0, p]), Buffer.from(this.flash)])));
      if (f.fc === 3) {
        const v = f.payload.subarray(1).toString("latin1"); this.writes.push(`${p}=${v}`);
        if (p === 21 && !this.refuse) this.flash = v;
        s.write(eybFrame(f.tid, 1, 255, 3, Buffer.from([0, p])));
        if (p === 29) { this.restarts++; this.running = this.flash; }
      }
    });
  }
  stop() { this.stopped = true; this.sock?.destroy(); }
}

describe("EASUN: підключення однією командою", () => {
  let t: TestApp, owner: ReturnType<typeof api>, staff: ReturnType<typeof api>, orgId: string, token: string, port = 0;
  let eyb: ReturnType<typeof createEybond>, srv: ReturnType<typeof startAnenjiServer>, dongle: Dongle;
  const id = eybondDeviceId(PN);
  const log = { info() {}, warn() {} } as any;
  const enroll = (tok: string, pn: string) => t.app.inject({ method: "POST", url: "/api/public/eybond/enroll", headers: { authorization: `Bearer ${tok}` }, payload: { pn } });
  const status = async (since = new Date(Date.now() - 60_000)) => (await t.app.inject({ method: "GET", url: `/api/public/eybond/enroll/${id}?since=${encodeURIComponent(since.toISOString())}`, headers: { authorization: `Bearer ${token}` } })).json();

  beforeAll(async () => {
    t = await makeTestApp({ eybondKick: (d: string) => eyb.kick(d) });
    owner = api(t.app, (await signUp(t.app, "owner@eas.test")).cookie); staff = api(t.app, (await signUp(t.app, "staff@eas.test")).cookie);
    orgId = (await owner.post("/api/orgs", { name: "Кавʼярня" })).json().id;
    await staff.post(`/api/invites/${(await owner.post(`/api/orgs/${orgId}/invites`, {})).json().token}/accept`);
    const ingest = { db: t.db, store: t.store, log, publish: async () => {}, minIntervalMs: 0 };
    eyb = createEybond({ db: t.db, log, ingest, upstream: null, home: { host: "localhost", port: 8899 }, intervalMs: 50, greetMs: 400 });
    srv = startAnenjiServer({ db: t.db, log, ingest, eybond: eyb, gapMs: 0, probeMs: 300 }, 0, "127.0.0.1");
    await until(() => srv.server.listening); port = (srv.server.address() as net.AddressInfo).port;
    dongle = new Dongle(port, PN);
  });
  afterAll(async () => { dongle.stop(); eyb.stop(); srv.server.close(); await t.close(); });

  it("без прохання власника в логер нічого не записується", async () => {
    dongle.redirect();
    await until(async () => (await t.store.get(id)));
    expect(dongle.writes).toEqual([]);
    expect(dongle.flash).toBe(FACTORY);
  });

  it("команду бере лише адмін; токен Felicity не підходить; у журналі токена немає", async () => {
    expect((await staff.post(`/api/orgs/${orgId}/eybond/setup`)).statusCode).toBe(403);
    const r = (await owner.post(`/api/orgs/${orgId}/eybond/setup`)).json();
    expect(r).toMatchObject({ server: "localhost:8899" });
    expect(r.command).toMatch(/^irm http:\/\/localhost:5173\/api\/public\/eybond\/setup\/[A-Za-z0-9_-]{32} \| iex$/);
    token = r.url.split("/").at(-1);
    const s = await t.app.inject({ method: "GET", url: `/api/public/eybond/setup/${token}` });
    expect(s.body).toContain(`$Token = '${token}'; $SrvHost = 'localhost'; $SrvPort = 8899`);
    expect(s.body).toContain("set>server=$($SrvIp):$($SrvPort);");
    expect((await t.app.inject({ method: "GET", url: `/api/public/eybond/setup/${"x".repeat(32)}` })).body).toMatch(/^Write-Host '/);
    const fel = (await owner.post(`/api/orgs/${orgId}/felicity/setup`)).json().url.split("/").at(-1);
    expect((await enroll(fel, PN)).statusCode).toBe(401);
    expect((await enroll(token, "сміття")).statusCode).toBe(400);
    const { redactNotifyUrl } = await import("../src/routes/notify.ts");
    expect(redactNotifyUrl(`/api/public/eybond/setup/${token}`)).toBe("/api/public/eybond/setup/***");
  });

  it("привʼязка, постійна адреса, перезапуск і повернення логера вже самостійно", async () => {
    expect((await enroll(token, PN)).json()).toEqual({ deviceId: id, name: "EASUN 000011" });
    expect((await status()).permanent).toBe(false);
    const since = new Date();
    dongle.redirect();
    await until(async () => { const s = await status(since); return s.connected && s.permanent; });
    expect(dongle.writes).toEqual([`21=${HOME}`, "29=1"]);
    expect(dongle.restarts).toBe(1);
    expect((await t.db.select().from(eybondLinks).where(eq(eybondLinks.deviceId, id)))[0]).toMatchObject({ wanted: null, error: null, prevServer: FACTORY });
    expect((await t.db.select().from(devices).where(eq(devices.id, id)))[0]).toMatchObject({ orgId, hw: "eybond", modelId: "easun-smg2" });
    expect((await enroll(token, PN2)).json().error).toBe("plan_limit");
  });

  it("повторна команда для вже підключеного логера нічого не пише і не губить стару адресу", async () => {
    await enroll(token, PN); const since = new Date(); dongle.redirect();
    await until(async () => { const s = await status(since); return s.connected && s.permanent; });
    expect(dongle.restarts).toBe(1);
    expect((await t.db.select().from(eybondLinks).where(eq(eybondLinks.deviceId, id)))[0]!.prevServer).toBe(FACTORY);
  });

  it("повернення на SmartESS: лише адмін свого закладу, стара адреса, до нас логер більше не йде", async () => {
    const url = `/api/orgs/${orgId}/devices/${id}/eybond/restore`;
    expect((await staff.post(url)).statusCode).toBe(403);
    const other = api(t.app, (await signUp(t.app, "other@eas.test")).cookie);
    const org2 = (await other.post("/api/orgs", { name: "Чужий" })).json().id;
    expect((await other.post(`/api/orgs/${org2}/devices/${id}/eybond/restore`)).statusCode).toBe(404);
    expect((await owner.post(url)).statusCode).toBe(202);
    await until(() => dongle.restarts === 2);
    expect(dongle.flash).toBe(FACTORY);
    await until(async () => (await t.db.select().from(devices).where(eq(devices.id, id)))[0]!.online === false);
    expect((await owner.post(url)).json().error).toBe("offline");
  });

  it("логер не прийняв адресу — не перезапускаємо, дані йдуть тимчасово, причина видна", async () => {
    dongle.refuse = true; await enroll(token, PN); dongle.redirect();
    const s: any = await until(async () => { const x = await status(); return x.error && x.connected && x; });
    expect(s).toMatchObject({ permanent: false, error: "логер не прийняв нову адресу сервера" });
    expect(dongle.restarts).toBe(2);
  });
});
