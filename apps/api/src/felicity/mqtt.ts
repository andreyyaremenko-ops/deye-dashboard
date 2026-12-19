/**
 * Мінімальний MQTT 3.1.1 — рівно те, що потрібно модулю Felicity (IOTH2407): CONNECT, SUBSCRIBE,
 * PUBLISH QoS 0/1, PING, DISCONNECT. Брокер нам не потрібен: модуль один на зʼєднання, а пакети
 * ми або розбираємо самі, або цілими кадрами пересилаємо в хмару Felicity.
 */

export const T = { CONNECT: 1, CONNACK: 2, PUBLISH: 3, PUBACK: 4, SUBSCRIBE: 8, SUBACK: 9, PINGREQ: 12, PINGRESP: 13, DISCONNECT: 14 } as const;

/** Модуль шле до ~1 КБ JSON; більший пакет — не від нього, зʼєднання рвемо. */
export const MAX_PACKET = 64 * 1024;

export interface Packet { type: number; flags: number; body: Buffer; raw: Buffer }

/** Ріже потік на цілі пакети; хвіст без повного пакета повертає як rest. */
export function splitPackets(buf: Buffer): { packets: Packet[]; rest: Buffer } {
  const packets: Packet[] = [];
  let i = 0;
  while (i < buf.length) {
    let len = 0, mult = 1, k = i + 1, done = false;
    for (let n = 0; n < 4 && k < buf.length; n++, k++) {
      const c = buf[k]!;
      len += (c & 0x7f) * mult; mult *= 128;
      if (!(c & 0x80)) { done = true; k++; break; }
    }
    if (!done) {
      if (k - i > 4) throw new Error("bad remaining length");
      break;                                     // довжина ще не дійшла
    }
    if (len > MAX_PACKET) throw new Error(`packet too large: ${len}`);
    if (k + len > buf.length) break;
    const h = buf[i]!;
    packets.push({ type: h >> 4, flags: h & 0x0f, body: buf.subarray(k, k + len), raw: buf.subarray(i, k + len) });
    i = k + len;
  }
  return { packets, rest: buf.subarray(i) };
}

function str(b: Buffer, at: number): [string, number] {
  if (at + 2 > b.length) throw new Error("short string");
  const n = b.readUInt16BE(at);
  if (at + 2 + n > b.length) throw new Error("short string");
  return [b.toString("utf8", at + 2, at + 2 + n), at + 2 + n];
}

export function parseConnect(body: Buffer): { protocol: string; clientId: string; username: string | null; keepAlive: number } {
  let [protocol, at] = str(body, 0);
  const flags = body[at + 1]!;
  const keepAlive = body.readUInt16BE(at + 2);
  at += 4;
  const [clientId, a1] = str(body, at); at = a1;
  if (flags & 0x04) { [, at] = str(body, at); [, at] = str(body, at); }   // will topic + message
  let username: string | null = null;
  if (flags & 0x80) [username, at] = str(body, at);
  return { protocol, clientId, username, keepAlive };
}

export function parsePublish(p: Packet): { topic: string; qos: number; id: number | null; payload: Buffer } {
  const [topic, at] = str(p.body, 0);
  const qos = (p.flags >> 1) & 3;
  const id = qos ? p.body.readUInt16BE(at) : null;
  return { topic, qos, id, payload: p.body.subarray(at + (qos ? 2 : 0)) };
}

export function parseSubscribe(body: Buffer): { id: number; topics: string[] } {
  const id = body.readUInt16BE(0);
  const topics: string[] = [];
  let at = 2;
  while (at < body.length) { const [t, a] = str(body, at); topics.push(t); at = a + 1; }   // +1: бажаний QoS
  return { id, topics };
}

function remaining(n: number): Buffer {
  const out: number[] = [];
  do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 0x80; out.push(b); } while (n);
  return Buffer.from(out);
}

const packet = (header: number, body: Buffer) => Buffer.concat([Buffer.from([header]), remaining(body.length), body]);
const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };

export const connack = (rc = 0) => Buffer.from([0x20, 2, 0, rc]);
export const puback = (id: number) => packet(0x40, u16(id));
export const suback = (id: number, n: number) => packet(0x90, Buffer.concat([u16(id), Buffer.alloc(n, 0)]));
export const pingresp = () => Buffer.from([0xd0, 0]);

export function publish(topic: string, payload: Buffer | string): Buffer {
  const t = Buffer.from(topic, "utf8");
  return packet(0x30, Buffer.concat([u16(t.length), t, Buffer.isBuffer(payload) ? payload : Buffer.from(payload, "utf8")]));
}

export function connect(clientId: string, username: string, password: string, keepAlive = 60): Buffer {
  const s = (v: string) => { const b = Buffer.from(v, "utf8"); return Buffer.concat([u16(b.length), b]); };
  return packet(0x10, Buffer.concat([s("MQTT"), Buffer.from([4, 0xc2]), u16(keepAlive), s(clientId), s(username), s(password)]));
}

export function subscribe(id: number, topics: string[]): Buffer {
  return packet(0x82, Buffer.concat([u16(id), ...topics.map((t) => { const b = Buffer.from(t); return Buffer.concat([u16(b.length), b, Buffer.from([0])]); })]));
}
