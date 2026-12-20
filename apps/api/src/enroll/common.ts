/**
 * Підключення логерів скриптом PowerShell з мережі закладу: одноразовий токен, привʼязка за серійником, статус і
 * спільні шматки скрипта. Користуються felicity/enroll.ts та eybond/enroll.ts (kind у токені — чий він).
 */
import { and, count, eq, lt, sql } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { devices, enrollTokens } from "../db/schema.ts";
import { randomToken, sha256 } from "../lib/crypto.ts";
import { conflict, notFound, unauthorized } from "../lib/errors.ts";
import { getOrgWithPlan, requireRole } from "../orgs/service.ts";

export type Db = PgDatabase<any, any, any>;
export type EnrollKind = "felicity" | "eybond";
export const ENROLL_TTL_MS = 30 * 60_000;
export const ENROLL_MAX_USES = 10;

export async function createSetupToken(db: Db, kind: EnrollKind, orgId: string, actorId: string, now = Date.now()) {
  await requireRole(db, orgId, actorId, "admin");
  const token = randomToken(24);
  const expiresAt = new Date(now + ENROLL_TTL_MS);
  await db.delete(enrollTokens).where(lt(enrollTokens.expiresAt, new Date(now)));
  await db.insert(enrollTokens).values({ orgId, kind, tokenHash: sha256(token), createdBy: actorId, expiresAt });
  return { token, expiresAt };
}

/** Організація за токеном; прострочений, вичерпаний чи виданий для іншого логера — 401. */
export async function tokenOrg(db: Db, kind: EnrollKind, token: string, now = Date.now()) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw unauthorized("Посилання недійсне");
  const [t] = await db.select().from(enrollTokens).where(and(eq(enrollTokens.tokenHash, sha256(token)), eq(enrollTokens.kind, kind)));
  if (!t || t.expiresAt.getTime() < now) throw unauthorized("Посилання прострочене — візьміть нову команду в кабінеті");
  return t;
}

export interface NewDevice { id: string; hw: string; fw: string; name: string; claimCode: string; modelId?: string }

/** Прив'язати логер до організації токена. Повторний виклик для свого ж логера — ок (скрипт можна перезапускати). */
export async function enrollDevice(db: Db, kind: EnrollKind, token: string, dev: NewDevice, now = Date.now()) {
  const t = await tokenOrg(db, kind, token, now);
  const { plan } = await getOrgWithPlan(db, t.orgId);
  const row = await db.transaction(async (tx) => {
    const [used] = await tx.update(enrollTokens).set({ uses: sql`${enrollTokens.uses} + 1` })
      .where(and(eq(enrollTokens.id, t.id), lt(enrollTokens.uses, ENROLL_MAX_USES))).returning({ uses: enrollTokens.uses });
    if (!used) throw unauthorized("Посилання вже використано максимальну кількість разів");
    const [d] = await tx.select().from(devices).where(eq(devices.id, dev.id)).for("update");
    if (d && d.hw !== dev.hw) throw conflict("Цей ідентифікатор належить іншому пристрою", "conflict");
    if (d?.orgId === t.orgId) return d;
    if (d?.orgId) throw conflict("Модуль уже привʼязано до іншої організації", "already_claimed");
    const [{ n }] = await tx.select({ n: count() }).from(devices).where(eq(devices.orgId, t.orgId)) as [{ n: number }];
    const limit = plan.limits.devices ?? 1;
    if (Number(n) >= limit) throw conflict(`Тариф дозволяє ${limit} логер(ів) — більше в тарифі Pro`, "plan_limit");
    if (d) {
      const [u] = await tx.update(devices).set({ orgId: t.orgId, claimedAt: new Date(now) }).where(eq(devices.id, dev.id)).returning();
      return u!;
    }
    const [c] = await tx.insert(devices).values({
      id: dev.id, hw: dev.hw, fw: dev.fw, modelId: dev.modelId, secretHash: "none", claimCodeHash: sha256(dev.claimCode),
      name: dev.name, orgId: t.orgId, claimedAt: new Date(now),
    }).returning();
    return c!;
  });
  return { deviceId: row.id, name: row.name };
}

/** Чи логер уже вийшов на зв'язок після `since` — скрипт чекає на це після перемикання. */
export async function enrollStatus(db: Db, kind: EnrollKind, token: string, deviceId: string, since: Date, now = Date.now()) {
  const t = await tokenOrg(db, kind, token, now);
  const [d] = await db.select({ online: devices.online, lastSeenAt: devices.lastSeenAt, name: devices.name }).from(devices)
    .where(and(eq(devices.id, deviceId), eq(devices.orgId, t.orgId)));
  if (!d) throw notFound("Пристрій не знайдено");
  const connected = d.online && !!d.lastSeenAt && d.lastSeenAt.getTime() > since.getTime();
  return { connected, name: d.name, lastSeenAt: d.lastSeenAt };
}

export const psStr = (s: string) => `'${s.replace(/'/g, "''")}'`;

// Спільні шматки скрипта: PowerShell 5.1+ (Windows 10/11 з коробки)
export const PS_PROLOGUE = `$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
`;
export const PS_SAY = `function Say([string]$t, [string]$c = 'Gray') { Write-Host $t -ForegroundColor $c }

`;
export const PS_PREFIXES = `function Get-Prefixes {
  $ips = @()
  try { $ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop | ForEach-Object { $_.IPAddress }) }
  catch { $ips = @([Net.Dns]::GetHostAddresses([Net.Dns]::GetHostName()) | Where-Object { $_.AddressFamily -eq 'InterNetwork' } | ForEach-Object { $_.ToString() }) }
  $ips | Where-Object { $_ -match '^(10\\.|192\\.168\\.|172\\.(1[6-9]|2[0-9]|3[01])\\.)' } | ForEach-Object { ($_ -split '\\.')[0..2] -join '.' } | Select-Object -Unique
}

`;
export const PS_API = `function Get-ApiError($e) {
  try { return (ConvertFrom-Json $e.ErrorDetails.Message).message } catch {}
  try { return $e.Exception.Message } catch { return "$e" }
}

function Invoke-Api([string]$Method, [string]$Path, $Body) {
  $h = @{ Authorization = "Bearer $Token" }
  if ($Body) {
    $json = [Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Compress))
    return Invoke-RestMethod -Method $Method -Uri "$Api$Path" -Headers $h -ContentType 'application/json; charset=utf-8' -Body $json -UseBasicParsing
  }
  return Invoke-RestMethod -Method $Method -Uri "$Api$Path" -Headers $h -UseBasicParsing
}

`;
