/**
 * Хмара Tuya (OpenAPI) без SDK: розумні розетки закладу (Smart Life). Сервер не бачить локальну мережу
 * закладу, тому керуємо через хмару — проєкт «Smart Home» на platform.tuya.com з привʼязаним акаунтом.
 *
 * Підпис (developer.tuya.com «Sign Requests for Cloud Authorization»; так само робить tinytuya):
 *   str  = client_id + [access_token] + t + stringToSign       (nonce необовʼязковий — не шлемо)
 *   sign = HMAC-SHA256(str, secret) у верхньому регістрі
 *   stringToSign = METHOD \n sha256(body) \n <підписані заголовки — у нас порожньо> \n шлях?відсортований_query
 * Токен живе 2 год; на «token invalid» беремо новий і повторюємо раз.
 */
import { createHash, createHmac } from "node:crypto";

export const TUYA_REGIONS = {
  eu: { url: "https://openapi.tuyaeu.com", label: "Центральна Європа" },
  we: { url: "https://openapi-weaz.tuyaeu.com", label: "Західна Європа" },
  us: { url: "https://openapi.tuyaus.com", label: "Західна Америка" },
  ue: { url: "https://openapi-ueaz.tuyaus.com", label: "Східна Америка" },
  in: { url: "https://openapi.tuyain.com", label: "Індія" },
  sg: { url: "https://openapi-sg.iotbing.com", label: "Сінгапур" },
  cn: { url: "https://openapi.tuyacn.com", label: "Китай" },
} as const;
export type TuyaRegion = keyof typeof TUYA_REGIONS;
export const isTuyaRegion = (v: string): v is TuyaRegion => v in TUYA_REGIONS;

export interface TuyaCredentials { region: TuyaRegion; accessId: string; accessSecret: string }

export interface TuyaSwitch { code: string; value: boolean }
export interface TuyaDevice { id: string; name: string; online: boolean; category: string; switches: TuyaSwitch[]; meter?: TuyaMeter }
/** Що пристрій міряє сам; поля, яких він не має, відсутні. */
export interface TuyaMeter { powerW?: number; voltageV?: number; currentA?: number; energyKwh?: number }

export class TuyaError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const TOKEN_INVALID = new Set(["1010", "1011", "1012"]);

/** Шлях із відсортованим query без URL-кодування — саме його підписує Tuya. */
export function signedUrl(path: string, query?: Record<string, string | number>): string {
  const keys = Object.keys(query ?? {}).sort();
  return keys.length ? `${path}?${keys.map((k) => `${k}=${query![k]}`).join("&")}` : path;
}

export function sign(c: TuyaCredentials, t: string, token: string, method: string, url: string, body: string): string {
  const stringToSign = `${method}\n${sha256(body)}\n\n${url}`;
  return createHmac("sha256", c.accessSecret).update(c.accessId + token + t + stringToSign, "utf8").digest("hex").toUpperCase();
}

/** Перемикачі розетки: булеві коди switch / switch_1 / switch_2… зі статусу пристрою. */
export function switchesOf(status: unknown): TuyaSwitch[] {
  if (!Array.isArray(status)) return [];
  return status.filter((s): s is TuyaSwitch => !!s && typeof s.code === "string" && /^switch(_\d+)?$/.test(s.code) && typeof s.value === "boolean")
    .map((s) => ({ code: s.code, value: s.value }));
}

/** Коди вимірів. `add_ele` свідомо не беремо: то приріст між звітами, а не лічильник. */
const METER_CODES: Record<string, keyof TuyaMeter> = {
  cur_power: "powerW", power_total: "powerW", cur_voltage: "voltageV", cur_current: "currentA", forward_energy_total: "energyKwh",
};
/** Множник до наших одиниць (Вт, В, А, кВт·год) для кожного коду пристрою. */
export type TuyaScales = Record<string, number>;

/** Масштаб і одиниця в кожної моделі свої (cur_power буває і 0.1, і 0.01 Вт), тому лише зі специфікації. */
export function scalesOf(spec: unknown): TuyaScales {
  const out: TuyaScales = {};
  const list = (spec as { status?: unknown } | null)?.status;
  for (const s of Array.isArray(list) ? list as { code?: string; values?: unknown }[] : []) {
    if (!s?.code || !(s.code in METER_CODES)) continue;
    let v: { scale?: unknown; unit?: unknown };
    try { v = typeof s.values === "string" ? JSON.parse(s.values) : s.values as typeof v; } catch { continue; }
    if (typeof v?.scale !== "number") continue;
    const unit = String(v.unit ?? "").toLowerCase();
    const k = unit === "kw" ? 1000 : unit === "ma" || unit === "mv" ? 0.001 : unit === "wh" || unit === "w·h" ? 0.001 : 1;
    out[s.code] = k / 10 ** v.scale;
  }
  return out;
}

export function meterOf(status: unknown, scales: TuyaScales): TuyaMeter | undefined {
  const m: TuyaMeter = {};
  for (const s of Array.isArray(status) ? status : []) {
    const key = METER_CODES[s?.code], k = scales[s?.code];
    if (key && k !== undefined && typeof s.value === "number") m[key] ??= Math.round(s.value * k * 1000) / 1000;
  }
  return Object.keys(m).length ? m : undefined;
}

const hasMeter = (status: unknown) => Array.isArray(status) && status.some((s) => s?.code in METER_CODES);
const SPEC_RETRY_MS = 10 * 60_000;

export class TuyaClient {
  /** Специфікації не міняються — по одному запиту на пристрій за життя процесу. */
  private readonly specs = new Map<string, { scales: TuyaScales; retryAt: number }>();
  private token = "";
  private tokenUntil = 0;
  readonly cred: TuyaCredentials;
  private readonly call: typeof fetch;

  constructor(cred: TuyaCredentials, call: typeof fetch = fetch) { this.cred = cred; this.call = call; }

  private async raw(method: "GET" | "POST", path: string, query?: Record<string, string | number>, body?: unknown, withToken = true) {
    const url = signedUrl(path, query);
    const text = body === undefined ? "" : JSON.stringify(body);
    const t = String(Date.now());
    const token = withToken ? this.token : "";
    const headers: Record<string, string> = {
      client_id: this.cred.accessId, sign: sign(this.cred, t, token, method, url, text), t, sign_method: "HMAC-SHA256", lang: "en",
    };
    if (token) headers.access_token = token;
    if (method === "POST") headers["content-type"] = "application/json";
    let res: Response;
    try {
      res = await this.call(TUYA_REGIONS[this.cred.region].url + encodeURI(url), { method, headers, body: text || undefined, signal: AbortSignal.timeout(10_000) });
    } catch (e) { throw new TuyaError("network", `Хмара Tuya недоступна: ${String(e)}`); }
    const j = await res.json().catch(() => null) as { success?: boolean; code?: number | string; msg?: string; result?: unknown } | null;
    if (!j) throw new TuyaError("bad_response", `Tuya відповіла ${res.status} без JSON`);
    if (!j.success) throw new TuyaError(String(j.code ?? "error"), j.msg ?? "помилка Tuya");
    return j.result;
  }

  private async ensureToken() {
    if (this.token && Date.now() < this.tokenUntil) return;
    this.token = "";
    const r = await this.raw("GET", "/v1.0/token", { grant_type: 1 }, undefined, false) as { access_token?: string; expire_time?: number };
    if (!r?.access_token) throw new TuyaError("bad_response", "Tuya не видала токен");
    this.token = r.access_token;
    this.tokenUntil = Date.now() + Math.max(60, (r.expire_time ?? 7200) - 300) * 1000;
  }

  async request(method: "GET" | "POST", path: string, query?: Record<string, string | number>, body?: unknown): Promise<unknown> {
    await this.ensureToken();
    try { return await this.raw(method, path, query, body); }
    catch (e) {
      if (!(e instanceof TuyaError) || !TOKEN_INVALID.has(e.code)) throw e;
      this.token = ""; await this.ensureToken();
      return this.raw(method, path, query, body);
    }
  }

  /** Пристрої привʼязаних до проєкту акаунтів Smart Life / Tuya (з перемикачами зі статусу). */
  async listDevices(): Promise<TuyaDevice[]> {
    const out: TuyaDevice[] = [];
    const metered: { dev: TuyaDevice; status: unknown }[] = [];
    let last = "";
    for (let page = 0; page < 20; page++) {
      const q: Record<string, string | number> = { size: 50 };
      if (last) q.last_row_key = last;
      const r = await this.request("GET", "/v1.0/iot-01/associated-users/devices", q) as { devices?: Record<string, unknown>[]; has_more?: boolean; last_row_key?: string };
      for (const d of r?.devices ?? []) {
        const dev: TuyaDevice = { id: String(d.id ?? ""), name: String(d.name ?? d.id ?? ""), online: d.online === true, category: String(d.category ?? ""), switches: switchesOf(d.status) };
        out.push(dev);
        if (dev.id && hasMeter(d.status)) metered.push({ dev, status: d.status });
      }
      if (!r?.has_more || !r.last_row_key) break;
      last = r.last_row_key;
    }
    for (let i = 0; i < metered.length; i += 5) {
      await Promise.all(metered.slice(i, i + 5).map(async ({ dev, status }) => { dev.meter = meterOf(status, await this.scales(dev.id)); }));
    }
    return out.filter((d) => d.id);
  }

  /** Без специфікації виміри не показуємо: вгаданий масштаб дав би помилку в 10 разів. */
  private async scales(id: string): Promise<TuyaScales> {
    const known = this.specs.get(id);
    if (known && Date.now() < known.retryAt) return known.scales;
    try {
      const scales = scalesOf(await this.request("GET", `/v1.0/iot-03/devices/${encodeURIComponent(id)}/specification`));
      this.specs.set(id, { scales, retryAt: Infinity });
      return scales;
    } catch {
      this.specs.set(id, { scales: {}, retryAt: Date.now() + SPEC_RETRY_MS });
      return {};
    }
  }

  async status(deviceId: string): Promise<TuyaSwitch[]> {
    return switchesOf(await this.request("GET", `/v1.0/iot-03/devices/${encodeURIComponent(deviceId)}/status`));
  }

  async setSwitch(deviceId: string, code: string, value: boolean): Promise<void> {
    await this.request("POST", `/v1.0/iot-03/devices/${encodeURIComponent(deviceId)}/commands`, undefined, { commands: [{ code, value }] });
  }
}
