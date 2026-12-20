/**
 * Сесія з інвертором EASUN / ISolar SMG-II через логер EyBond: опитування раз на 10 с і ретрансляція в хмару
 * SmartESS, щоб рідний застосунок не втратив станцію. Для хмари ми — логер: відповідаємо його серійником, а її запити
 * до інвертора ставимо в ту саму чергу, що й свої. Ідентичність пристрою — серійник логера (PN).
 */
import net from "node:net";
import { eq } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { maps } from "@deye/register-maps";
import { devices } from "../db/schema.ts";
import { sha256, sha256hex } from "../lib/crypto.ts";
import { handleStatus, handleTelemetry, type IngestDeps } from "../mqtt/ingest.ts";
import { EybondLink, type EybondMode } from "./link.ts";
import { provision, type Home } from "./provision.ts";

export const EYBOND_HW = "eybond";
export const SMG2_MODEL_ID = "easun-smg2";
const SLAVE = 1;
const REG_SN = 186, REG_RATED = 643, REG_BAT_V = 215, REG_BAT_V_11K = 277;
const DEAD_POLLS = 3;
/** Хмара ще памʼятає попереднє зʼєднання логера і перші два-три рве: спершу повторюємо швидко. */
const UPSTREAM_RETRY_MS = 3_000, UPSTREAM_FAST_TRIES = 6, UPSTREAM_SLOW = 10;

export const eybondDeviceId = (pn: string) => sha256hex(`eybond:${pn}`).slice(0, 12);
/** Код привʼязки — останні 10 символів серійника логера (PN): як у Felicity й Anenji. */
export const eybondClaimCode = (pn: string) => pn.slice(-10);
/** ASCII, по два символи в регістрі. */
export const ascii2 = (regs: number[]) => regs.map((v) => String.fromCharCode(v >> 8, v & 0xff)).join("").replace(/[^\x20-\x7e]/g, "").trim();

export interface EybondDeps {
  db: PgDatabase<any, any, any>; ingest: IngestDeps; log: IngestDeps["log"];
  /** "host:port" хмари SmartESS; null — без ретрансляції */
  upstream: { host: string; port: number } | null;
  /** адреса, яку записуємо в логер, коли власник попросив постійне підключення */
  home: Home;
  intervalMs?: number; greetMs?: number; retryMs?: number;
}
export interface EybondSessionInfo {
  ip: string; pn: string; deviceId: string; mode: EybondMode | null; sn: string; ratedW: number | null;
  polls: number; cloud: boolean; cloudRequests: number; lastPollAt: string | null; lastError: string | null;
}

export class EybondSession {
  deviceId = "";
  private helloPn: string;
  private sn = "";
  private ratedW: number | null = null;
  private polls = 0;
  private failed = 0;
  private cloudRequests = 0;
  private cloudTries = 0;
  private cloudOk = false;
  private lastPollAt: Date | null = null;
  private lastError: string | null = null;
  private stopped = false;
  /** запис, що саме йде: «офлайн» ставимо після нього, інакше він поверне «онлайн» */
  private writing: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;
  private up: net.Socket | null = null;
  private upTimer: NodeJS.Timeout | null = null;
  private link: EybondLink;
  private sock: net.Socket;
  private deps: EybondDeps;
  readonly ip: string;

  /** pn — серійник, яким логер назвався на heartbeat (sniffEybond) */
  constructor(sock: net.Socket, deps: EybondDeps, helloPn: string) {
    this.helloPn = helloPn;
    this.sock = sock; this.deps = deps; this.ip = sock.remoteAddress ?? "";
    this.link = new EybondLink(sock);
    sock.on("close", () => this.stop("closed"));
    sock.on("error", () => {});
  }

  get pn() { return this.link.pn; }

  info(): EybondSessionInfo {
    return { ip: this.ip, pn: this.pn, deviceId: this.deviceId, mode: this.link.mode, sn: this.sn, ratedW: this.ratedW, polls: this.polls,
      cloud: this.cloudOk, cloudRequests: this.cloudRequests, lastPollAt: this.lastPollAt?.toISOString() ?? null, lastError: this.lastError };
  }

  async start(): Promise<boolean> {
    const done = await provision(this.deps.db, this.link, eybondDeviceId(this.helloPn), this.deps.home);
    if (done !== "none") this.deps.log.info({ ip: this.ip, pn: this.helloPn, done }, "eybond: адреса сервера в логері");
    if (done === "restarted") { this.sock.destroy(); return false; }
    if (!(await this.link.greet(this.deps.greetMs))) {
      this.deps.log.info({ ip: this.ip }, "eybond: логер не назвався");
      this.sock.destroy();
      return false;
    }
    const sn = await this.link.read(SLAVE, REG_SN, 12);
    if (sn.ok) this.sn = ascii2(sn.regs);
    const rated = await this.link.read(SLAVE, REG_RATED, 1);
    if (rated.ok) this.ratedW = rated.regs[0]!;
    const bat = await this.link.read(SLAVE, REG_BAT_V, 1), bat11 = await this.link.read(SLAVE, REG_BAT_V_11K, 1);
    // у моделей на 11 кВт ті самі величини за іншими адресами: чужа карта показала б нулі як справжні дані
    const other = (!bat.ok || !bat.regs[0]) && bat11.ok && bat11.regs[0]! > 0;
    this.deps.log.info({ ip: this.ip, pn: this.pn, mode: this.link.mode, sn: this.sn, ratedW: this.ratedW, other }, "eybond: логер на звʼязку");
    if (this.stopped) return false;
    this.deviceId = eybondDeviceId(this.pn);
    if (!(await this.ensureDevice())) { this.sock.destroy(); return false; }
    await handleStatus(this.deps.ingest, this.deviceId, "online");
    if (this.stopped) return false;
    this.connectCloud();
    if (other) { this.lastError = "SMG-II 11 кВт: карти ще немає"; this.deps.log.warn({ pn: this.pn }, "eybond: модель з іншою картою регістрів"); }
    else void this.loop();
    return true;
  }

  private async ensureDevice(): Promise<boolean> {
    const set = { fw: this.link.mode!, inverterSerial: this.sn || undefined };
    await this.deps.db.insert(devices).values({
      id: this.deviceId, hw: EYBOND_HW, ...set, secretHash: "none", claimCodeHash: sha256(eybondClaimCode(this.pn)),
      modelId: SMG2_MODEL_ID, name: `EASUN ${this.pn.slice(-6)}`,
    }).onConflictDoNothing();
    const [d] = await this.deps.db.select({ hw: devices.hw }).from(devices).where(eq(devices.id, this.deviceId));
    if (d?.hw !== EYBOND_HW) return false;
    await this.deps.db.update(devices).set(set).where(eq(devices.id, this.deviceId));
    return true;
  }

  async pollOnce(): Promise<boolean> {
    const ranges: { start: number; regs: string }[] = [];
    for (const [lo, hi] of maps[SMG2_MODEL_ID]!.pollRanges) {
      const r = await this.link.read(SLAVE, lo, hi - lo);
      if (!r.ok) { this.lastError = `регістр ${lo}: ${r.reason}`; return false; }
      ranges.push({ start: lo, regs: r.regs.map((v) => v.toString(16).padStart(4, "0")).join("") });
    }
    if (this.stopped) return false;
    const job = handleTelemetry(this.deps.ingest, this.deviceId, JSON.stringify({ seq: this.polls + 1, ts: Math.floor(Date.now() / 1000), uptime: 0, stick: 0, ranges }));
    this.writing = job.catch(() => {});
    const r = await job;
    if (r.ok) { this.polls++; this.lastPollAt = new Date(); this.lastError = null; } else this.lastError = r.reason;
    return true;
  }

  private async loop() {
    while (!this.stopped) {
      const t0 = Date.now();
      try { this.failed = (await this.pollOnce()) ? 0 : this.failed + 1; }
      catch (e) { this.lastError = String(e); this.deps.log.warn({ pn: this.pn, err: String(e) }, "eybond: помилка циклу"); }
      if (this.failed >= DEAD_POLLS) { this.deps.log.warn({ pn: this.pn, err: this.lastError }, "eybond: інвертор мовчить, рвемо зʼєднання"); this.sock.destroy(); return; }
      if (this.stopped) return;
      await new Promise<void>((r) => { this.timer = setTimeout(r, Math.max(50, (this.deps.intervalMs ?? 10_000) - (Date.now() - t0))); });
    }
  }

  /** Хмара говорить лише мовою raw; логеру в режимі eyb відповісти їй нічим. */
  private connectCloud() {
    const to = this.deps.upstream;
    if (!to || this.stopped || !this.link.pnReply) return;
    const up = net.connect(to);
    this.up = up;
    up.on("data", (d: Buffer) => {
      this.cloudRequests++;
      if (!this.cloudOk && d[0] === SLAVE) {             // до опитування інвертора доходить лише прийняте зʼєднання
        this.cloudOk = true; this.cloudTries = 0;
        this.deps.log.info({ pn: this.pn }, "eybond: хмара SmartESS прийняла логер");
      }
      // власник перевів логер до нас; хмара може лише читати адресу сервера, а не міняти її назад
      if (/^AT\+CLDSRVHOST\d*=/.test(d.toString("latin1"))) { this.deps.log.warn({ pn: this.pn }, "eybond: хмара хотіла змінити адресу сервера"); return; }
      const answer = d.toString("latin1").startsWith("AT+DTUPN?") ? Promise.resolve(this.link.pnReply) : this.link.request(Buffer.from(d));
      void answer.then((r) => { if (r && !up.destroyed) up.write(r); });
    });
    up.on("error", (e) => this.deps.log.info({ pn: this.pn, err: e.message }, "eybond: хмара недоступна"));
    up.on("close", () => {
      if (this.up === up) this.up = null;
      this.cloudOk = false;
      const pause = (this.deps.retryMs ?? UPSTREAM_RETRY_MS) * (++this.cloudTries > UPSTREAM_FAST_TRIES ? UPSTREAM_SLOW : 1);
      if (!this.stopped) this.upTimer = setTimeout(() => this.connectCloud(), pause);
    });
  }

  /** replaced — той самий логер уже на новому зʼєднанні: пристрій лишається онлайн. */
  stop(reason: string, replaced = false) {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.upTimer) clearTimeout(this.upTimer);
    this.up?.destroy();
    this.link.stop();
    this.sock.destroy();
    if (this.deviceId && !replaced) void this.writing.then(() => handleStatus(this.deps.ingest, this.deviceId, "offline")).catch(() => {});
    if (this.pn) this.deps.log.info({ ip: this.ip, pn: this.pn, reason, polls: this.polls, lastError: this.lastError }, "eybond: сесія завершена");
  }
}
