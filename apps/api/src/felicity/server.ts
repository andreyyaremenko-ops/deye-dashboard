/**
 * Приймач модулів Felicity (IOTH2407): MQTT поверх TLS, порт 18883 (8883 зайнятий нашим Mosquitto).
 * Модуль переводять на нас командою `traceCMD::set srv <IP> 18883` на його порт 53970 з локальної
 * мережі (docs/PROTOCOL.md §8). Сертифікат модуль не перевіряє, тому досить самопідписаного RSA:
 * генеруємо при старті в тимчасовий каталог (не в MEDIA_ROOT — той роздає Caddy).
 */
import tls from "node:tls";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { FelicitySession, type FelicitySessionDeps, type FelicitySessionInfo } from "./session.ts";

const IDLE_MS = 3 * 60_000;                 // модуль пінгує кожні 30 с
const MAX_CONNECTIONS = 64;
const MAX_PER_IP = 8;                       // кілька станцій за одним NAT
const UPSTREAM_TIMEOUT_MS = 10_000;

/** Ключ і сертифікат: з файлів, якщо задано, інакше новий самопідписаний (потрібен openssl). */
export function loadTlsCert(certPath?: string, keyPath?: string): { cert: Buffer; key: Buffer } {
  if (certPath && keyPath) return { cert: readFileSync(certPath), key: readFileSync(keyPath) };
  const dir = mkdtempSync(join(tmpdir(), "felicity-tls-"));
  const cert = join(dir, "c.pem"), key = join(dir, "k.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert,
    "-days", "3650", "-subj", "/CN=felicity-relay"], { stdio: "ignore" });
  if (!existsSync(cert)) throw new Error("openssl не створив сертифікат");
  return { cert: readFileSync(cert), key: readFileSync(key) };
}

/** "host:port" хмари Felicity -> фабрика зʼєднань; "off" чи порожньо — без ретрансляції. */
export function upstreamFactory(spec: string): (() => Promise<Duplex>) | null {
  const s = spec.trim();
  if (!s || s === "off") return null;
  const i = s.lastIndexOf(":");
  const host = i > 0 ? s.slice(0, i) : s;
  const port = i > 0 ? Number(s.slice(i + 1)) : 8883;
  return () => new Promise<Duplex>((resolve, reject) => {
    const up = tls.connect({ host, port, servername: host });
    const t = setTimeout(() => { up.destroy(); reject(new Error("timeout")); }, UPSTREAM_TIMEOUT_MS);
    up.once("secureConnect", () => { clearTimeout(t); resolve(up); });
    up.once("error", (e) => { clearTimeout(t); reject(e); });
  });
}

export interface FelicityServerDeps extends FelicitySessionDeps {
  tls: { cert: Buffer; key: Buffer };
}

export function startFelicityServer(deps: FelicityServerDeps, port: number, host = "0.0.0.0") {
  const sessions = new Set<FelicitySession>();
  const server = tls.createServer({ cert: deps.tls.cert, key: deps.tls.key, handshakeTimeout: 20_000 }, (sock) => {
    const ip = sock.remoteAddress ?? "";
    const fromIp = [...sessions].filter((s) => s.ip === ip).length;
    if (sessions.size >= MAX_CONNECTIONS || fromIp >= MAX_PER_IP) {
      deps.log.warn({ ip, total: sessions.size, fromIp }, "felicity: зайве зʼєднання відкинуто");
      sock.destroy();
      return;
    }
    sock.setTimeout(IDLE_MS);
    sock.setNoDelay(true);
    // той самий модуль перепідключився — старе зʼєднання закриваємо, щойно відомий серійник
    const session = new FelicitySession(sock, ip, deps, (s) => {
      for (const prev of sessions) if (prev !== s && prev.sn === s.sn) prev.stop("замінено новим зʼєднанням", true);
    });
    sessions.add(session);
    sock.on("timeout", () => sock.destroy());
    sock.on("close", () => sessions.delete(session));
  });
  server.on("tlsClientError", (e, s) => { deps.log.info({ ip: s.remoteAddress, err: e.message }, "felicity: TLS не вдався"); });
  server.listen(port, host, () => deps.log.info({ port }, "felicity server listening"));
  return {
    server,
    list: (): FelicitySessionInfo[] => [...sessions].map((s) => s.info()),
  };
}
