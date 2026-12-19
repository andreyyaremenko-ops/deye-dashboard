/**
 * Одне зʼєднання модуля Felicity. Модуль — MQTT-клієнт (clientId = серійник модуля), ми — сервер.
 *
 * Ретрансляція: якщо задано upstream (хмара Felicity), CONNECT модуля йде туди як є, а далі пакети
 * пересилаються цілими кадрами в обидва боки — застосунок FSolar працює як раніше. Між кадрами
 * хмари ми вставляємо свій запит `read/<SN>`; модуль відповідає свіжим `iot` за 2–3 с, і ця
 * відповідь іде і нам, і в хмару. Без upstream (вимкнено чи хмара недоступна) відповідаємо самі:
 * CONNACK, SUBACK, PUBACK, PINGRESP.
 *
 * Сам модуль шле `iot` лише раз на 5 хв, тому опитування — головне джерело даних.
 */
import type { Duplex } from "node:stream";
import { eq } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { devices } from "../db/schema.ts";
import { sha256 } from "../lib/crypto.ts";
import { handleMetrics, handleStatus, type IngestDeps } from "../mqtt/ingest.ts";
import { connack, parseConnect, parsePublish, parseSubscribe, pingresp, puback, publish, splitPackets, suback, T, type Packet } from "./mqtt.ts";
import { felicityClaimCode, felicityDeviceId, isInverterIot, SN_RE, toMetrics } from "./payload.ts";

export const FELICITY_HW = "felicity";

export interface FelicitySessionDeps {
  db: PgDatabase<any, any, any>;
  ingest: IngestDeps;
  log: IngestDeps["log"];
  intervalMs?: number;
  /** Зʼєднання з хмарою Felicity; null — працюємо без неї. */
  upstream?: (() => Promise<Duplex>) | null;
}

export interface FelicitySessionInfo {
  ip: string; sn: string; deviceId: string; relay: boolean; polls: number; packets: number; lastAt: string; lastError: string | null;
}

export class FelicitySession {
  sn = "";
  deviceId = "";
  devSn = "";
  relay = false;
  polls = 0;
  packets = 0;
  lastAt = 0;
  lastError: string | null = null;
  readonly ip: string;
  private buf: Buffer = Buffer.alloc(0);
  private upBuf: Buffer = Buffer.alloc(0);
  private up: Duplex | null = null;
  private state: "wait_connect" | "connecting" | "ready" | "closed" = "wait_connect";
  private pending: Buffer[] = [];
  private timer: NodeJS.Timeout | null = null;
  private cmdId = 0;
  private readonly sock: Duplex;
  private readonly deps: FelicitySessionDeps;
  private readonly onIdentified: ((s: FelicitySession) => void) | undefined;

  constructor(sock: Duplex, ip: string, deps: FelicitySessionDeps, onIdentified?: (s: FelicitySession) => void) {
    this.sock = sock; this.ip = ip; this.deps = deps; this.onIdentified = onIdentified;
    sock.on("data", (c: Buffer) => this.onModule(c));
    sock.on("close", () => this.stop("closed"));
    sock.on("error", (e: Error) => this.stop(e.message));
  }

  /** Окремим методом: стан міняється під час await, а звуження типу TS цього не бачить. */
  private closed() { return this.state === "closed"; }

  info(): FelicitySessionInfo {
    return { ip: this.ip, sn: this.sn, deviceId: this.deviceId, relay: this.relay, polls: this.polls, packets: this.packets,
      lastAt: this.lastAt ? new Date(this.lastAt).toISOString() : "", lastError: this.lastError };
  }

  private onModule(chunk: Buffer) {
    if (this.state === "closed") return;
    this.buf = Buffer.concat([this.buf, chunk]);
    let packets: Packet[];
    try { ({ packets, rest: this.buf } = splitPackets(this.buf)); }
    catch (e) { this.deps.log.warn({ ip: this.ip, err: String(e) }, "felicity: зіпсований потік"); this.sock.destroy(); return; }
    for (const p of packets) {
      if (this.state === "wait_connect") { void this.onConnect(p); continue; }
      if (this.state === "connecting") { this.pending.push(p.raw); continue; }   // підписки, поки хмара відповідає
      this.handle(p);
    }
  }

  private async onConnect(p: Packet) {
    if (p.type !== T.CONNECT) { this.sock.destroy(); return; }
    let clientId: string;
    try { ({ clientId } = parseConnect(p.body)); } catch { this.sock.destroy(); return; }
    if (!SN_RE.test(clientId)) {
      this.deps.log.warn({ ip: this.ip, clientId: clientId.slice(0, 40) }, "felicity: чужий clientId, зʼєднання відкинуто");
      this.sock.destroy(); return;
    }
    this.state = "connecting";
    this.sn = clientId;
    this.devSn = clientId.slice(1);              // уточниться з devBasic / iot
    this.deviceId = felicityDeviceId(clientId);
    this.onIdentified?.(this);
    try {
      if (!(await this.ensureDevice())) { this.sock.destroy(); return; }
    } catch (e) { this.deps.log.warn({ sn: this.sn, err: String(e) }, "felicity: збій реєстрації"); this.sock.destroy(); return; }

    if (this.deps.upstream) {
      try {
        const up = await this.deps.upstream();
        if (this.closed()) { up.destroy(); return; }
        this.up = up; this.relay = true;
        up.on("data", (c: Buffer) => this.onCloud(c));
        up.on("close", () => { if (this.state !== "closed") { this.deps.log.info({ sn: this.sn }, "felicity: хмара закрила зʼєднання"); this.sock.destroy(); } });
        up.on("error", () => {});
        up.write(p.raw);
      } catch (e) {
        this.lastError = `хмара недоступна: ${String(e)}`;
        this.deps.log.warn({ sn: this.sn, err: String(e) }, "felicity: хмара недоступна, працюємо самі");
      }
    }
    if (this.closed()) return;
    if (!this.relay) this.sock.write(connack());
    this.state = "ready";
    for (const raw of this.pending.splice(0)) for (const q of splitPackets(raw).packets) this.handle(q);
    await handleStatus(this.deps.ingest, this.deviceId, "online").catch(() => {});
    this.deps.log.info({ ip: this.ip, sn: this.sn, deviceId: this.deviceId, relay: this.relay, claimCode: felicityClaimCode(this.sn) }, "felicity: сесія почалась");
    this.schedule(Math.min(3000, this.deps.intervalMs ?? 10_000));   // перший запит — коли модуль уже підписався
  }

  /** Пакет від модуля після CONNECT. */
  private handle(p: Packet) {
    if (this.up) this.up.write(p.raw);
    if (p.type === T.PUBLISH) {
      let msg;
      try { msg = parsePublish(p); } catch { return; }
      if (!this.up && msg.qos === 1 && msg.id !== null) this.sock.write(puback(msg.id));
      void this.onPublish(msg.topic, msg.payload);
    } else if (!this.up) {
      if (p.type === T.SUBSCRIBE) { try { const s = parseSubscribe(p.body); this.sock.write(suback(s.id, s.topics.length)); } catch { /* */ } }
      else if (p.type === T.PINGREQ) this.sock.write(pingresp());
      else if (p.type === T.DISCONNECT) this.sock.end();
    }
  }

  /** Від хмари — лише цілими кадрами, щоб наш запит не вклинився посеред чужого пакета. */
  private onCloud(chunk: Buffer) {
    this.upBuf = Buffer.concat([this.upBuf, chunk]);
    let packets: Packet[];
    try { ({ packets, rest: this.upBuf } = splitPackets(this.upBuf)); }
    catch { this.up?.destroy(); return; }
    for (const p of packets) this.sock.write(p.raw);
  }

  private async onPublish(topic: string, payload: Buffer) {
    let o: unknown;
    try { o = JSON.parse(payload.toString("utf8")); } catch { return; }
    if (!o || typeof o !== "object") return;
    const rec = o as Record<string, unknown>;
    if (topic === "devBasic" && typeof rec.version === "string" && typeof rec.DevSN === "string" && /[1-9]/.test(rec.DevSN)) {   // у BMS DevSN — самі нулі
      this.devSn = rec.DevSN;
      await this.deps.db.update(devices).set({ fw: `fw ${rec.version}`.slice(0, 40), inverterSerial: rec.DevSN })
        .where(eq(devices.id, this.deviceId)).catch(() => {});
      return;
    }
    if (topic !== "iot" || !isInverterIot(o)) return;
    if (typeof rec.DevSN === "string" && rec.DevSN) this.devSn = rec.DevSN;
    try {
      const r = await handleMetrics(this.deps.ingest, this.deviceId, toMetrics(o));
      if (r.ok) { this.packets++; this.lastAt = Date.now(); this.lastError = null; }
      else if (r.reason !== "rate_limited") this.lastError = r.reason;
    } catch (e) {
      this.lastError = String(e);
      this.deps.log.warn({ sn: this.sn, err: String(e) }, "felicity: збій інжесту");
    }
  }

  private schedule(ms: number) {
    if (this.state === "closed") return;
    this.timer = setTimeout(() => { this.poll(); this.schedule(this.deps.intervalMs ?? 10_000); }, ms);
  }

  /** Запит, який шле хмара, коли в FSolar відкрито станцію: operation 6 = поточні дані. */
  private poll() {
    if (this.state !== "ready") return;
    this.cmdId = this.cmdId % 60000 + 1;
    const body = JSON.stringify({ CommVer: 1, cmdID: this.cmdId, wifiSN: this.sn, DevSN: this.devSn, operation: 6 });
    this.sock.write(publish(`read/${this.sn}`, body));
    this.polls++;
  }

  /**
   * false — id уже має пристрій іншого типу (збіг хешу малоймовірний, але чужу станцію не чіпаємо).
   * Порт відкритий у світ, а пароль модуля однаковий для всіх, тому той, хто знає серійник, може
   * слати дані від його імені — так само, як зі стіками Solarman. Привʼязка — лише кодом з наліпки.
   */
  private async ensureDevice(): Promise<boolean> {
    const [d] = await this.deps.db.select({ hw: devices.hw }).from(devices).where(eq(devices.id, this.deviceId));
    if (d) {
      if (d.hw === FELICITY_HW) return true;
      this.deps.log.warn({ deviceId: this.deviceId, hw: d.hw }, "felicity: id належить пристрою іншого типу");
      return false;
    }
    await this.deps.db.insert(devices).values({
      id: this.deviceId, hw: FELICITY_HW, fw: "mqtt", secretHash: "none",
      claimCodeHash: sha256(felicityClaimCode(this.sn)), name: `Felicity ${this.sn.slice(-6)}`,
    }).onConflictDoNothing();
    this.deps.log.info({ deviceId: this.deviceId, claimCode: felicityClaimCode(this.sn) }, "felicity: пристрій зареєстровано");
    return true;
  }

  /** replaced — той самий модуль уже на новому зʼєднанні: «offline» затер би його «online». */
  stop(reason: string, replaced = false) {
    if (this.state === "closed") return;
    const wasReady = this.state === "ready";
    this.state = "closed";
    if (this.timer) clearTimeout(this.timer);
    this.up?.destroy();
    this.sock.destroy();
    if (wasReady && !replaced && this.deviceId) void handleStatus(this.deps.ingest, this.deviceId, "offline").catch(() => {});
    this.deps.log.info({ sn: this.sn, reason }, "felicity: сесія закінчилась");
  }
}
