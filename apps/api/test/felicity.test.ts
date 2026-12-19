/**
 * Модуль Felicity IOTH2407 (IVEM6048): MQTT поверх TLS. Фікстури — справжні пакети, захоплені
 * 2026-12-19 (серійники замінено). Емулюємо модуль: CONNECT, підписки, відповідь `iot` на наш
 * `read/<SN>`; окремо — ретрансляція в «хмару», щоб FSolar не втратив станцію.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import net from "node:net";
import tls from "node:tls";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { eq } from "drizzle-orm";
import { makeTestApp, type TestApp } from "./helpers.ts";
import { devices, telemetry } from "../src/db/schema.ts";
import { sha256 } from "../src/lib/crypto.ts";
import { clearModelCache } from "../src/mqtt/ingest.ts";
import { connack, connect, parsePublish, publish, splitPackets, subscribe, suback, T, type Packet } from "../src/felicity/mqtt.ts";
import { felicityClaimCode, felicityDeviceId, isInverterIot, toMetrics } from "../src/felicity/payload.ts";
import { loadTlsCert, startFelicityServer } from "../src/felicity/server.ts";

const FIX = join(import.meta.dirname, "fixtures/felicity");
const fixture = (n: string) => JSON.parse(readFileSync(join(FIX, `${n}.json`), "utf8"));
const SN = "I099999000000000001";
const TOPICS = ["ota", "set", "date", "read", "wfDebug", "setSN"].map((t) => `${t}/${SN}`);

describe("Felicity: розбір iot", () => {
  it("IVEM від батареї без мережі: значення збігаються з тим, що показував інвертор", () => {
    const m = toMetrics(fixture("iot"));
    expect(m).toMatchObject({
      load_v_l1: 230.1, load_a_l1: 0.1, load_hz: 50.01, load_w: 0, load_va: 23, load_pct: 0,
      grid_v_l1: 0, grid_w: 0,
      bat_v: 53.14, bat_a: 2, bat_w: 111, bat_soc: 96, bat_temp_c: 19, temp_heatsink_c: 37,
    });
    expect(m.pv_w).toBe(0);
  });

  it("заряд від мережі без навантаження: мережа = зарядне з ACin[3][1]", () => {
    const m = toMetrics(fixture("iot-grid-charge"));
    expect(m).toMatchObject({ grid_v_l1: 229.9, grid_hz: 50, grid_w: 1052, load_w: 0, bat_w: -1018, bat_a: -18, bat_soc: 94 });
  });

  it("другий iot того самого модуля — від BMS, не від інвертора", () => {
    expect(isInverterIot(fixture("iot-bms"))).toBe(false);
    expect(isInverterIot(fixture("iot"))).toBe(true);
  });

  it("заряд: плюс у пристрою = мінус у нас; null і відсутні рядки не дають метрик", () => {
    const m = toMetrics({ ACout: [[2300, null, null]], Batt: [[54000], [150], [810, 0]], PV: [[3500, 0, 0], [52, 0, 0], [1820, 0, 0]] });
    expect(m).toMatchObject({ bat_a: -15, bat_w: -810, pv1_v: 350, pv1_a: 5.2, pv1_w: 1820, pv_w: 1820 });
    expect(m).not.toHaveProperty("grid_v_l1");
    expect(m).not.toHaveProperty("pv2_w");
  });

  it("id і код привʼязки зі серійника модуля", () => {
    expect(felicityDeviceId(SN)).toMatch(/^[0-9a-f]{12}$/);
    expect(felicityClaimCode(SN)).toBe("0000000001");
  });
});

describe("Felicity: кодек MQTT", () => {
  it("ріже потік на пакети, довга довжина і хвіст", () => {
    const big = publish("iot", JSON.stringify(fixture("iot")));
    const all = Buffer.concat([connect(SN, "u", "p"), big, Buffer.from([0xc0, 0x00])]);
    const a = splitPackets(all.subarray(0, all.length - 30));
    expect(a.packets.map((p) => p.type)).toEqual([T.CONNECT]);
    const b = splitPackets(all);
    expect(b.packets.map((p) => p.type)).toEqual([T.CONNECT, T.PUBLISH, T.PINGREQ]);
    expect(b.rest.length).toBe(0);
    expect(JSON.parse(parsePublish(b.packets[1]!).payload.toString()).DevSN).toBe("099999000000000001");
  });

  it("сміття замість довжини — помилка, а не нескінченне очікування", () => {
    expect(() => splitPackets(Buffer.from([0x30, 0xff, 0xff, 0xff, 0xff, 0x01]))).toThrow();
  });
});

/** Емулятор модуля: TLS-клієнт, що на `read/<SN>` з operation 6 відповідає iot. */
async function fakeModule(port: number, clientId = SN) {
  const sock = tls.connect({ host: "127.0.0.1", port, rejectUnauthorized: false });
  await new Promise<void>((r, j) => { sock.once("secureConnect", () => r()); sock.once("error", j); });
  const got: Packet[] = [];
  let buf: Buffer = Buffer.alloc(0);
  sock.on("data", (c: Buffer) => {
    buf = Buffer.concat([buf, c]);
    const s = splitPackets(buf); buf = s.rest;
    for (const p of s.packets) {
      got.push(p);
      if (p.type === T.PUBLISH) {
        const m = parsePublish(p);
        if (m.topic === `read/${clientId}` && JSON.parse(m.payload.toString()).operation === 6) {
          sock.write(publish("iot", JSON.stringify(fixture("iot"))));
          sock.write(publish("iot", JSON.stringify(fixture("iot-bms"))));
        }
      }
    }
  });
  sock.write(connect(clientId, "felicityClient", "x"));
  sock.write(subscribe(2, TOPICS));
  sock.write(publish("devBasic", JSON.stringify(fixture("devBasic"))));
  return { sock, got };
}

const until = async (f: () => boolean | Promise<boolean>, ms = 4000) => {
  const t0 = Date.now();
  while (!(await f())) { if (Date.now() - t0 > ms) throw new Error("timeout"); await new Promise((r) => setTimeout(r, 30)); }
};

describe("Felicity: приймач", () => {
  let t: TestApp;
  const cert = loadTlsCert();
  const log = { info() {}, warn() {} };
  beforeAll(async () => { t = await makeTestApp(); clearModelCache(); });
  afterAll(async () => { await t.close(); });

  it("без хмари: сам відповідає як брокер, опитує і пише метрики", async () => {
    const ingest = { db: t.db, store: t.store, publish: async () => {}, log, minIntervalMs: 0 };
    const srv = startFelicityServer({ db: t.db, ingest, log, intervalMs: 150, upstream: null, tls: cert }, 0, "127.0.0.1");
    await new Promise((r) => srv.server.once("listening", r));
    const port = (srv.server.address() as net.AddressInfo).port;
    const m = await fakeModule(port);
    const id = felicityDeviceId(SN);

    await until(() => m.got.some((p) => p.type === T.CONNACK) && m.got.some((p) => p.type === T.SUBACK));
    await until(async () => (await t.db.select().from(telemetry).where(eq(telemetry.deviceId, id))).length > 0);
    const reads = m.got.filter((p) => p.type === T.PUBLISH).map((p) => parsePublish(p));
    expect(reads[0]!.topic).toBe(`read/${SN}`);
    expect(JSON.parse(reads[0]!.payload.toString())).toMatchObject({ wifiSN: SN, operation: 6 });

    const [d] = await t.db.select().from(devices).where(eq(devices.id, id));
    expect(d).toMatchObject({ hw: "felicity", fw: "fw 2.15", inverterSerial: "099999000000000001", claimCodeHash: sha256("0000000001") });
    const rows = await t.db.select({ metric: telemetry.metric, value: telemetry.value }).from(telemetry).where(eq(telemetry.deviceId, id));
    const v = Object.fromEntries(rows.map((r) => [r.metric, r.value]));
    expect(v.bat_soc).toBe(96);
    expect(v.load_v_l1).toBe(230.1);
    expect(srv.list()[0]).toMatchObject({ sn: SN, relay: false });

    m.sock.destroy();
    await until(() => srv.list().length === 0);
    srv.server.close();
  });

  it("чужий clientId — зʼєднання рветься, пристрій не зʼявляється", async () => {
    const ingest = { db: t.db, store: t.store, publish: async () => {}, log, minIntervalMs: 0 };
    const srv = startFelicityServer({ db: t.db, ingest, log, intervalMs: 150, upstream: null, tls: cert }, 0, "127.0.0.1");
    await new Promise((r) => srv.server.once("listening", r));
    const m = await fakeModule((srv.server.address() as net.AddressInfo).port, "../../etc");
    await new Promise<void>((r) => m.sock.once("close", () => r()));
    expect(m.got.some((p) => p.type === T.CONNACK)).toBe(false);
    srv.server.close();
  });

  it("з хмарою: CONNECT і пакети модуля йдуть туди, відповіді хмари — модулю, наш запит теж", async () => {
    const cloudGot: Packet[] = [];
    const cloud = net.createServer((s) => {
      let buf: Buffer = Buffer.alloc(0);
      s.on("data", (c: Buffer) => {
        buf = Buffer.concat([buf, c]);
        const r = splitPackets(buf); buf = r.rest;
        for (const p of r.packets) {
          cloudGot.push(p);
          if (p.type === T.CONNECT) s.write(connack());
          if (p.type === T.SUBSCRIBE) s.write(suback(p.body.readUInt16BE(0), TOPICS.length));
        }
      });
    });
    await new Promise<void>((r) => cloud.listen(0, "127.0.0.1", () => r()));
    const cport = (cloud.address() as net.AddressInfo).port;
    const upstream = () => new Promise<Duplex>((r, j) => { const s = net.connect(cport, "127.0.0.1", () => r(s)); s.once("error", j); });

    const ingest = { db: t.db, store: t.store, publish: async () => {}, log, minIntervalMs: 0 };
    const srv = startFelicityServer({ db: t.db, ingest, log, intervalMs: 150, upstream, tls: cert }, 0, "127.0.0.1");
    await new Promise((r) => srv.server.once("listening", r));
    const m = await fakeModule((srv.server.address() as net.AddressInfo).port);

    await until(() => cloudGot.filter((p) => p.type === T.PUBLISH && parsePublish(p).topic === "iot").length >= 2);
    expect(cloudGot[0]!.type).toBe(T.CONNECT);
    expect(cloudGot.some((p) => p.type === T.SUBSCRIBE)).toBe(true);
    // CONNACK і SUBACK — від хмари, рівно по одному (ми самі не відповідали)
    expect(m.got.filter((p) => p.type === T.CONNACK)).toHaveLength(1);
    expect(m.got.filter((p) => p.type === T.SUBACK)).toHaveLength(1);
    expect(srv.list()[0]).toMatchObject({ relay: true });

    m.sock.destroy();
    await until(() => srv.list().length === 0);
    srv.server.close(); cloud.close();
  });
});
