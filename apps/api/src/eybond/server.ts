/**
 * Логери EyBond / SmartESS (EASUN) на спільному з Anenji порту 8899: на інші порти `set>server` їх не привів. docs/PROTOCOL.md §9.
 * Розпізнати треба ДО проб Anenji: запит Modbus TCP (MBAP, функція 3) цей логер читає як «записати параметр».
 */
import type net from "node:net";
import { heartbeat, PN_RE, takeEyb } from "./link.ts";
import { EybondSession, type EybondDeps, type EybondSessionInfo } from "./session.ts";

const IDLE_MS = 5 * 60_000;
const MAX_CONNECTIONS = 64;
const MAX_PER_IP = 8;
const HELLO_WAIT_MS = 300;

/** "host:port"; порожньо чи off — без ретрансляції. */
export function parseUpstream(spec: string): { host: string; port: number } | null {
  const m = /^([a-z0-9._-]+):(\d{2,5})$/i.exec(spec.trim());
  return m ? { host: m[1]!, port: Number(m[2]) } : null;
}

/**
 * Серійник, якщо це логер EyBond; інакше null. Хто заговорив сам (Solarman V5) — не він. Решті шлемо heartbeat: шлюз Modbus TCP бачить у ньому
 * читання (protocol id 0, функція 1), прозорий мост передає в лінію, де інвертор відкидає його по CRC.
 * head — байти, які логер надіслав сам: їх треба віддати наступному розбору.
 */
export function sniffEybond(sock: net.Socket, waitMs = 1500, helloMs = HELLO_WAIT_MS): Promise<{ pn: string | null; head: Buffer }> {
  return new Promise((resolve) => {
    let buf: Buffer = Buffer.alloc(0), asked = false;
    const done = (pn: string | null) => {
      clearTimeout(timer); sock.off("data", onData); sock.off("close", onClose);
      // відповідь на наш heartbeat далі не потрібна; кадр Solarman (0xA5) міг просто запізнитись
      resolve({ pn, head: !asked || buf[0] === 0xa5 ? buf : Buffer.alloc(0) });
    };
    const onClose = () => done(null);
    const onData = (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (!asked) return done(null);
      try {
        const t = takeEyb(buf);
        if (t) done(t.frame.fc === 1 ? PN_RE.exec(t.frame.payload.toString("latin1"))?.[0] ?? null : null);
      } catch { done(null); }
    };
    let timer = setTimeout(() => {
      asked = true; sock.write(heartbeat(1));
      timer = setTimeout(() => done(null), waitMs);
    }, helloMs);
    sock.on("data", onData); sock.on("close", onClose);
  });
}

export function createEybond(deps: EybondDeps) {
  const sessions = new Set<EybondSession>();
  const accept = (sock: net.Socket, pn: string) => {
    const ip = sock.remoteAddress ?? "";
    if (sock.destroyed) return;
    if (sessions.size >= MAX_CONNECTIONS || [...sessions].filter((s) => s.ip === ip).length >= MAX_PER_IP) {
      deps.log.warn({ ip, total: sessions.size }, "eybond: зайве зʼєднання відкинуто");
      sock.destroy();
      return;
    }
    sock.setTimeout(IDLE_MS, () => sock.destroy());
    const s = new EybondSession(sock, deps, pn);
    sessions.add(s);
    sock.on("close", () => sessions.delete(s));
    void s.start().then((ok) => {
      if (ok) for (const prev of sessions) if (prev !== s && prev.pn === s.pn) prev.stop("замінено новим зʼєднанням", true);
    }).catch((e) => { deps.log.warn({ ip, err: String(e) }, "eybond: сесія не почалась"); sock.destroy(); });
  };
  const kick = (deviceId: string) => { for (const s of sessions) if (s.deviceId === deviceId) s.stop("перепідключення на прохання власника"); };
  return { accept, kick, list: (): EybondSessionInfo[] => [...sessions].map((s) => s.info()), stop: () => { for (const s of sessions) s.stop("server"); } };
}
