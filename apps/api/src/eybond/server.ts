/** TCP-приймач логерів EyBond / SmartESS (EASUN), порт 8898 (пʼятизначного `set>server` не сприйняв). docs/PROTOCOL.md §9. */
import net from "node:net";
import { EybondSession, type EybondDeps, type EybondSessionInfo } from "./session.ts";

const IDLE_MS = 5 * 60_000;
const MAX_CONNECTIONS = 64;
const MAX_PER_IP = 8;

/** "host:port"; порожньо чи off — без ретрансляції. */
export function parseUpstream(spec: string): { host: string; port: number } | null {
  const m = /^([a-z0-9.-]+):(\d{2,5})$/i.exec(spec.trim());
  return m ? { host: m[1]!, port: Number(m[2]) } : null;
}

export function startEybondServer(deps: EybondDeps, port: number, host = "0.0.0.0") {
  const sessions = new Set<EybondSession>();
  const server = net.createServer((sock) => {
    const ip = sock.remoteAddress ?? "";
    if (sessions.size >= MAX_CONNECTIONS || [...sessions].filter((s) => s.ip === ip).length >= MAX_PER_IP) {
      deps.log.warn({ ip, total: sessions.size }, "eybond: зайве зʼєднання відкинуто");
      sock.destroy();
      return;
    }
    sock.setTimeout(IDLE_MS, () => sock.destroy());
    sock.setNoDelay(true);
    const s = new EybondSession(sock, deps);
    sessions.add(s);
    sock.on("close", () => sessions.delete(s));
    void s.start().then((ok) => {
      if (ok) for (const prev of sessions) if (prev !== s && prev.pn === s.pn) prev.stop("замінено новим зʼєднанням", true);
    }).catch((e) => { deps.log.warn({ ip, err: String(e) }, "eybond: сесія не почалась"); sock.destroy(); });
  });
  server.listen(port, host, () => deps.log.info({ port }, "eybond server listening"));
  return { server, list: (): EybondSessionInfo[] => [...sessions].map((s) => s.info()), stop: () => { for (const s of sessions) s.stop("server"); server.close(); } };
}
