/**
 * Канал до інвертора через логер EyBond («Wi-Fi Plug», застосунок SmartESS; такі йдуть з EASUN, Anenji SMG-II, PowMr).
 * Логер сам підключається до сервера і чекає, поки той заговорить. Є дві мови:
 *   raw — так робить хмара dtu_ess.eybond.com:18899: `AT+DTUPN?` -> серійник логера, далі голий Modbus RTU;
 *   eyb — старіша: заголовок tid(2) devcode(2) len(2) addr(1) fc(1), heartbeat fc=1 -> серійник, RTU всередині fc=4.
 * Починаємо з AT; якщо логер мовчить — heartbeat. Лінія одна на всіх, тому запити (наші й хмари) йдуть чергою.
 */
import type net from "node:net";
import { buildRtuRead, parseRtuRead, type RtuResult } from "../anenji/rtu.ts";
import { modbusCrc } from "../solarman/client.ts";

export type EybondMode = "raw" | "eyb";
export const PN_RE = /[A-Z][A-Z0-9]{13,19}/;
export const AT_PN = Buffer.from("AT+DTUPN?\r\n");
const DEVCODE = 0x0994, FC_HEARTBEAT = 1, FC_GET = 2, FC_SET = 3, FC_FORWARD = 4;
const QUIET_MS = 300;                // відповідь невідомої довжини закінчилась, коли логер замовк
const MAX_QUEUE = 16;

export function eybFrame(tid: number, devcode: number, addr: number, fc: number, payload: Buffer): Buffer {
  const h = Buffer.alloc(8);
  h.writeUInt16BE(tid & 0xffff, 0); h.writeUInt16BE(devcode, 2); h.writeUInt16BE(payload.length + 2, 4);
  h[6] = addr; h[7] = fc;
  return Buffer.concat([h, payload]);
}
export interface EybFrame { tid: number; devcode: number; addr: number; fc: number; payload: Buffer }
/** Перший кадр буфера; null — ще не весь. Довжина поза межами — сміття, зʼєднання не врятувати. */
export function takeEyb(buf: Buffer): { frame: EybFrame; rest: Buffer } | null {
  if (buf.length < 8) return null;
  const len = buf.readUInt16BE(4);
  if (len < 2 || len > 1024) throw new Error("eybond: битий кадр");
  if (buf.length < 6 + len) return null;
  return { frame: { tid: buf.readUInt16BE(0), devcode: buf.readUInt16BE(2), addr: buf[6]!, fc: buf[7]!, payload: Buffer.from(buf.subarray(8, 6 + len)) }, rest: Buffer.from(buf.subarray(6 + len)) };
}
export function heartbeat(tid: number, now = new Date(), everyS = 60): Buffer {
  const p = Buffer.from([now.getFullYear() - 2000, now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds(), 0, 0]);
  p.writeUInt16BE(everyS, 6);
  return eybFrame(tid, 0, 1, FC_HEARTBEAT, p);
}

export const crcOk = (b: Buffer) => b.length >= 4 && modbusCrc(b.subarray(0, b.length - 2)) === b.readUInt16LE(b.length - 2);
/** Довжина RTU-відповіді на запит req; 0 — даних мало, null — довжину наперед не знаємо. */
export function rtuReplyLen(req: Buffer, b: Buffer): number | null {
  const fn = req[1]!;
  if (b.length < 3) return 0;
  if (b[1]! & 0x80) return 5;
  if (fn === 3 || fn === 4) return 5 + b[2]!;
  return fn === 5 || fn === 6 || fn === 15 || fn === 16 ? 8 : null;
}

interface Job { req: Buffer; rtu: boolean; timeout: number; resolve: (b: Buffer | null) => void }

export class EybondLink {
  mode: EybondMode | null = null;
  pn = "";
  /** дослівна відповідь логера на AT+DTUPN? — саме її віддаємо хмарі від його імені */
  pnReply: Buffer | null = null;
  private sock: net.Socket;
  private buf: Buffer = Buffer.alloc(0);
  private queue: Job[] = [];
  private busy = false;
  private tid = 0;
  private closed = false;
  private wake: (() => void) | null = null;
  private hb: NodeJS.Timeout | null = null;

  constructor(sock: net.Socket) {
    this.sock = sock;
    sock.on("data", (d: Buffer) => {
      this.buf = this.buf.length + d.length > 8192 ? Buffer.from(d) : Buffer.concat([this.buf, d]);
      this.wake?.();
    });
    sock.on("close", () => this.stop());
  }

  private waitData(ms: number) {
    return new Promise<void>((r) => {
      const t = setTimeout(done, Math.max(0, ms));
      const self = this;
      function done() { clearTimeout(t); self.wake = null; r(); }
      this.wake = done;
    });
  }

  /** Серійник логера і мова, якою він говорить. */
  async greet(timeoutMs = 4000): Promise<boolean> {
    const raw = await this.exchangeRaw(AT_PN, false, timeoutMs);
    const pn = raw && PN_RE.exec(raw.toString("latin1").replace(/AT\+DTUPN/g, ""))?.[0];
    if (pn) { this.mode = "raw"; this.pn = pn; this.pnReply = raw; return true; }
    if (this.closed) return false;
    this.buf = Buffer.alloc(0);
    const f = await this.exchangeEyb(heartbeat(this.nextTid()), (x) => x.fc === FC_HEARTBEAT, timeoutMs);
    const pn2 = f && PN_RE.exec(f.payload.toString("latin1"))?.[0];
    if (!pn2) return false;
    this.mode = "eyb"; this.pn = pn2;
    this.hb = setInterval(() => { if (!this.closed) this.sock.write(heartbeat(this.nextTid())); }, 60_000);
    return true;
  }

  /** Параметр самого логера (не інвертора): мова eyb, fc 2 — прочитати. Лише до greet(). null — немає або мовчить. */
  async getParam(n: number, timeoutMs = 4000): Promise<string | null> {
    const f = await this.exchangeEyb(eybFrame(this.nextTid(), 1, 0xff, FC_GET, Buffer.from([n])), (x) => x.fc === FC_GET && x.payload[1] === n, timeoutMs);
    return f && f.payload[0] === 0 ? f.payload.subarray(2).toString("latin1") : null;
  }
  /** fc 3 — записати. Змінює логер назавжди: викликає лише provision.ts. */
  async setParam(n: number, value: string, timeoutMs = 4000): Promise<boolean> {
    const f = await this.exchangeEyb(eybFrame(this.nextTid(), 1, 0xff, FC_SET, Buffer.concat([Buffer.from([n]), Buffer.from(value, "latin1")])), (x) => x.fc === FC_SET && x.payload[1] === n, timeoutMs);
    return f?.payload[0] === 0;
  }

  private nextTid() { this.tid = (this.tid % 0xfffe) + 1; return this.tid; }

  private async exchangeRaw(req: Buffer, rtu: boolean, timeout: number): Promise<Buffer | null> {
    this.buf = Buffer.alloc(0);                 // хвіст запізнілої відповіді не має стати відповіддю на новий запит
    this.sock.write(req);
    const end = Date.now() + timeout;
    while (!this.closed) {
      const left = end - Date.now();
      if (left <= 0) return this.buf.length && !rtu ? Buffer.from(this.buf) : null;
      const size = this.buf.length;
      if (rtu) {
        const need = rtuReplyLen(req, this.buf);
        if (need && size >= need) { const f = Buffer.from(this.buf.subarray(0, need)); this.buf = Buffer.from(this.buf.subarray(need)); return crcOk(f) ? f : null; }
        await this.waitData(left);
        continue;
      }
      if (size > 2 && this.buf.subarray(size - 2).toString() === "\r\n") return Buffer.from(this.buf);   // AT-відповідь повна
      await this.waitData(size ? Math.min(left, QUIET_MS) : left);
      if (size && this.buf.length === size) return Buffer.from(this.buf);
    }
    return null;
  }

  private async exchangeEyb(frame: Buffer, match: (f: EybFrame) => boolean, timeout: number): Promise<EybFrame | null> {
    this.sock.write(frame);
    const end = Date.now() + timeout;
    while (!this.closed) {
      let t: ReturnType<typeof takeEyb>;
      try { t = takeEyb(this.buf); } catch { this.sock.destroy(); return null; }
      if (t) { this.buf = t.rest; if (match(t.frame)) return t.frame; continue; }
      const left = end - Date.now();
      if (left <= 0) return null;
      await this.waitData(left);
    }
    return null;
  }

  /** Один запит у лінію; null — мовчанка, битий кадр або зʼєднання закрите. Не-RTU (AT-команди хмари) — лише в raw. */
  request(req: Buffer, timeout = 4000): Promise<Buffer | null> {
    if (this.closed || this.queue.length >= MAX_QUEUE) return Promise.resolve(null);
    const rtu = req.length >= 8 && crcOk(req) && [3, 4, 5, 6, 15, 16].includes(req[1]!);
    return new Promise((resolve) => { this.queue.push({ req, rtu, timeout, resolve }); void this.pump(); });
  }

  private async pump() {
    if (this.busy) return;
    this.busy = true;
    for (let j = this.queue.shift(); j; j = this.queue.shift()) {
      if (this.closed) { j.resolve(null); continue; }
      if (this.mode === "raw") { j.resolve(await this.exchangeRaw(j.req, j.rtu, j.timeout)); continue; }
      if (!j.rtu) { j.resolve(null); continue; }
      const tid = this.nextTid();
      const f = await this.exchangeEyb(eybFrame(tid, DEVCODE, j.req[0]!, FC_FORWARD, j.req), (x) => x.fc === FC_FORWARD && x.tid === tid, j.timeout);
      j.resolve(f && crcOk(f.payload) ? f.payload : null);
    }
    this.busy = false;
  }

  async read(slave: number, start: number, count: number): Promise<RtuResult | { ok: false; reason: "timeout" }> {
    const r = await this.request(buildRtuRead(slave, start, count));
    return r ? parseRtuRead(r, slave, count) : { ok: false, reason: "timeout" };
  }

  stop() {
    if (this.closed) return;
    this.closed = true;
    if (this.hb) clearInterval(this.hb);
    this.wake?.();
    for (const j of this.queue.splice(0)) j.resolve(null);
  }
}
