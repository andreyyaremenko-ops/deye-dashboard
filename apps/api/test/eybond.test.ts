/** Логер EyBond / SmartESS з EASUN SMG-II: емулюємо логер (обидві мови) і хмару, регістри — зі справжнього знімка. */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import net from "node:net";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { rangesToTable } from "@deye/register-maps";
import { makeTestApp, type TestApp } from "./helpers.ts";
import { devices, telemetry } from "../src/db/schema.ts";
import { config } from "../src/config.ts";
import { sha256 } from "../src/lib/crypto.ts";
import { buildRtuRead, buildRtuReadReply, parseRtuRead } from "../src/anenji/rtu.ts";
import { eybFrame, takeEyb } from "../src/eybond/link.ts";
import { createEybond, parseUpstream } from "../src/eybond/server.ts";
import { startAnenjiServer } from "../src/anenji/server.ts";
import { eybondClaimCode, eybondDeviceId } from "../src/eybond/session.ts";

const dump = JSON.parse(readFileSync(new URL("../../../spike/dumps/smg2/easun-smg2_20261220.json", import.meta.url), "utf8"));
const until = async (f: () => unknown, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } throw new Error("не дочекались"); };

const writes: Buffer[] = [];
/** Логер: мовчить, поки сервер не заговорить. parts — відповідь рветься на шматки, як у справжній мережі. */
function dongle(port: number, pn: string, mode: "raw" | "eyb", patch: [number, number][] = []) {
  const regs = new Map([...rangesToTable(dump.ranges), ...patch]);
  const seen: Buffer[] = [];
  const answer = (q: Buffer) => buildRtuReadReply(q[0]!, Array.from({ length: q.readUInt16BE(4) }, (_, i) => regs.get(q.readUInt16BE(2) + i) ?? 0));
  const s = net.connect(port, "127.0.0.1");
  s.on("error", () => {});
  let buf: Buffer = Buffer.alloc(0);
  s.on("data", (d) => {
    seen.push(Buffer.from(d));
    // живий логер розуміє heartbeat у будь-якому режимі, а fc 3 для нього — запис параметра
    if (d.length >= 8 && d.readUInt16BE(2) === 0 && d[7] === 3) writes.push(d);
    if (mode === "raw" && d.length === 16 && d[7] === 1) { s.write(eybFrame(d.readUInt16BE(0), 0x0102, 255, 1, Buffer.from(pn))); return; }
    if (mode === "raw") {
      if (d.toString("latin1").startsWith("AT+DTUPN?")) { s.write(`AT+DTUPN:${pn}\r\n`); return; }
      if (d.toString("latin1").startsWith("AT+")) { s.write("AT+WFSS:-30\r\n"); return; }
      const a = answer(d); s.write(a.subarray(0, 4)); setTimeout(() => s.write(a.subarray(4)), 5);
      return;
    }
    if (d.toString("latin1").startsWith("AT+")) return;
    buf = Buffer.concat([buf, d]);
    for (let t = takeEyb(buf); t; t = takeEyb(buf)) {
      buf = t.rest;
      if (t.frame.fc === 1) s.write(eybFrame(t.frame.tid, 0x0102, 255, 1, Buffer.from(pn)));
      if (t.frame.fc === 4) s.write(eybFrame(t.frame.tid, t.frame.devcode, 1, 4, answer(t.frame.payload)));
    }
  });
  return { s, seen };
}

describe("EyBond / EASUN SMG-II", () => {
  let t: TestApp, port = 0, srv: ReturnType<typeof createEybond>, shared: ReturnType<typeof startAnenjiServer>, cloud: net.Server;
  const cloudGot: Buffer[] = []; let cloudSock: net.Socket | null = null, dropped = 0;
  const log = { info() {}, warn() {} } as any;

  beforeAll(async () => {
    t = await makeTestApp();
    cloud = net.createServer((c) => { cloudSock = c; c.on("error", () => {}); c.on("data", (d) => cloudGot.push(Buffer.from(d))); c.write("AT+DTUPN?\r\n"); if (dropped++ < 2) setTimeout(() => c.destroy(), 30); });   // як справжня: перші два рве
    await new Promise<void>((r) => cloud.listen(0, "127.0.0.1", r));
    const ingest = { db: t.db, store: t.store, log, publish: async () => {}, minIntervalMs: 0 };
    srv = createEybond({ home: { host: "tv.example.com", port: 8899 }, db: t.db, log, ingest,
      upstream: { host: "127.0.0.1", port: (cloud.address() as net.AddressInfo).port }, intervalMs: 60, greetMs: 400, retryMs: 40 });
    shared = startAnenjiServer({ db: t.db, log, ingest, eybond: srv, gapMs: 0, probeMs: 300 }, 0, "127.0.0.1");
    await until(() => shared.server.listening);
    port = (shared.server.address() as net.AddressInfo).port;
  });
  afterAll(async () => { srv.stop(); shared.server.close(); cloud.close(); cloudSock?.destroy(); await t.close(); });

  it("мова хмари: серійник, пристрій, телеметрія, а SmartESS бачить логер як і раніше", async () => {
    const pn = "E50000000000000001", id = eybondDeviceId(pn);
    const d = dongle(port, pn, "raw");
    await until(async () => (await t.db.select().from(telemetry).where(eq(telemetry.deviceId, id))).length >= 2);
    const [dev] = await t.db.select().from(devices).where(eq(devices.id, id));
    expect(dev).toMatchObject({ hw: "eybond", modelId: "easun-smg2", online: true, fw: "raw" });
    expect(dev!.claimCodeHash).toEqual(sha256(eybondClaimCode(pn)));
    expect((await t.store.get(id))!.metrics).toMatchObject({ bat_soc: 100, load_w: 52, grid_w: 0, bat_v: 52 });
    // хмара отримала дослівну відповідь логера, а її запит до інвертора виконано поміж нашими
    await until(() => cloudGot.some((b) => b.toString() === `AT+DTUPN:${pn}\r\n`));
    await until(() => dropped >= 3);
    cloudSock!.write("AT+WFSS?\r\n");
    await new Promise((r) => setTimeout(r, 80));
    cloudSock!.write(buildRtuRead(1, 643, 1));
    await until(() => cloudGot.some((b) => { const r = parseRtuRead(b, 1, 1); return r.ok && r.regs[0] === 6200; }));
    expect(srv.list().find((s) => s.pn === pn)!.cloud).toBe(true);
    // самі ми лише читаємо
    expect(d.seen.filter((b) => !b.toString("latin1").startsWith("AT+")).slice(1).every((b) => b[1] === 3)).toBe(true);
    expect(shared.list()).toHaveLength(0);                   // до проб Anenji не дійшло
    d.s.destroy();
    await until(async () => (await t.db.select().from(devices).where(eq(devices.id, id)))[0]!.online === false);
  });

  it("стара мова: на AT логер мовчить, працює heartbeat і обгортка", async () => {
    const pn = "E50000000000000002", id = eybondDeviceId(pn);
    const d = dongle(port, pn, "eyb");
    await until(async () => (await t.store.get(id))?.metrics.bat_soc === 100);
    expect(srv.list().find((s) => s.pn === pn)).toMatchObject({ mode: "eyb", ratedW: 6200, cloud: false });
    d.s.destroy();
  });

  it("перепідключення замінює старе зʼєднання, пристрій лишається онлайн", async () => {
    const pn = "E50000000000000003", id = eybondDeviceId(pn);
    const a = dongle(port, pn, "raw"); await until(() => t.store.get(id));
    const b = dongle(port, pn, "raw"); await until(() => a.s.destroyed);
    await until(() => srv.list().filter((s) => s.pn === pn).length === 1);
    expect((await t.db.select().from(devices).where(eq(devices.id, id)))[0]!.online).toBe(true);
    b.s.destroy();
  });

  it("модель з іншою картою (11 кВт) телеметрії не дає; мовчун і сміття відкидаються", async () => {
    const pn = "E50000000000000004";
    const d = dongle(port, pn, "raw", [[215, 0], [277, 520]]);
    await until(() => srv.list().some((s) => s.pn === pn && s.lastError));
    await new Promise((r) => setTimeout(r, 200));
    expect(await t.db.select().from(telemetry).where(eq(telemetry.deviceId, eybondDeviceId(pn)))).toHaveLength(0);
    d.s.destroy();
    expect(writes).toHaveLength(0);
    // мовчун дістається Anenji, а не губиться
    const s = net.connect(port, "127.0.0.1"); s.on("error", () => {}); s.resume();
    await until(() => shared.list().length === 1);
    s.destroy();
    expect(() => takeEyb(Buffer.from("GET / HTTP/1.1\r\n"))).toThrow();
    expect(parseUpstream("off")).toBeNull();
    expect(parseUpstream(config.EYBOND_UPSTREAM)).toEqual({ host: "dtu_ess.eybond.com", port: 18899 });   // підкреслення в назві — справжнє
  });
});
