/**
 * HTTP-тули асистента. Адресу задає клієнт, а запит іде з нашого сервера, тому: лише https, без редиректів, і
 * зʼєднання тільки з публічною адресою — перевірка в lookup самого зʼєднання, тож DNS не підмінить її між
 * перевіркою і запитом. Інакше через тул можна було б дістати Postgres чи Redis з docker-мережі.
 */
import { request } from "node:https";
import { lookup as dnsLookup } from "node:dns";
import { BlockList, isIP } from "node:net";
import type { AssistantHttpTool } from "@deye/shared/assistant";

const blocked = new BlockList();
for (const [a, n] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) blocked.addSubnet(a, n, "ipv4");
export function isPublicIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return !blocked.check(ip, "ipv4");
  // з IPv6 — лише глобальні 2000::/3, без 6to4 (2002::) і Teredo (2001:0::), що загортають IPv4
  if (v === 6) return /^[23][0-9a-f]{3}:/i.test(ip) && !/^(2002:|2001:(0{1,4}:|:))/i.test(ip);
  return false;
}

export const TOOL_TIMEOUT_MS = 8_000;
const MAX_REPLY = 16_000;

/** Лише оголошені параметри, потрібного типу; усе інше модель могла вигадати. */
export function cleanArgs(tool: AssistantHttpTool, args: Record<string, unknown>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const p of tool.params) {
    const v = args[p.name];
    if (v === undefined || v === null || v === "") { if (p.required) throw new Error(`немає параметра ${p.name}`); continue; }
    if (p.type === "number") { const n = Number(v); if (!Number.isFinite(n)) throw new Error(`${p.name} має бути числом`); out[p.name] = n; }
    else if (p.type === "boolean") out[p.name] = v === true || v === "true";
    else out[p.name] = String(v).slice(0, 2000);
  }
  return out;
}

export function callHttpTool(tool: AssistantHttpTool, args: Record<string, unknown>): Promise<string> {
  const data = cleanArgs(tool, args);
  const url = new URL(tool.url);
  if (url.protocol !== "https:") throw new Error("лише https");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublicIp(host)) throw new Error("адреса не публічна");      // для голого IP lookup не викликається
  if (tool.method === "GET") for (const [k, v] of Object.entries(data)) url.searchParams.set(k, String(v));
  const body = tool.method === "POST" ? JSON.stringify(data) : null;
  return new Promise((resolve, reject) => {
    const req = request(url, {
      method: tool.method, agent: false, signal: AbortSignal.timeout(TOOL_TIMEOUT_MS),
      headers: { accept: "application/json, text/plain", "user-agent": "assistant-tool", ...(tool.auth ? { authorization: tool.auth } : {}),
        ...(body !== null ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) } : {}) },
      lookup: (h, o, cb) => dnsLookup(h, { ...o, all: true }, (err, list) => {
        if (err) return cb(err, "", 4);
        const ok = list.filter((a) => isPublicIp(a.address));
        if (!ok.length) return cb(new Error("адреса не публічна"), "", 4);
        if (o.all) (cb as unknown as (e: null, l: typeof ok) => void)(null, ok); else cb(null, ok[0]!.address, ok[0]!.family);
      }),
    }, (res) => {
      const chunks: Buffer[] = []; let n = 0;
      const done = () => {
        const text = Buffer.concat(chunks).toString("utf8").slice(0, MAX_REPLY);
        if ((res.statusCode ?? 500) >= 300) reject(new Error(`сервіс відповів ${res.statusCode}`)); else resolve(text || "виконано");
      };
      res.on("data", (c: Buffer) => { chunks.push(c); n += c.length; if (n > MAX_REPLY * 4) { done(); res.destroy(); } });
      res.on("end", done); res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body ?? undefined);
  });
}
