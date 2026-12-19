/**
 * Підключення логера Felicity без ручного `traceCMD`: адмін бере в кабінеті одноразову команду
 * PowerShell, скрипт у мережі закладу знаходить модулі (TCP 53970), прив'язує їх до організації
 * токеном і перемикає модуль на наш сервер. Консоль модуля доступна лише з локальної мережі, тож
 * сервер сам цього зробити не може — лише видати скрипт і прийняти результат.
 *
 * Порядок у скрипті навмисний: спершу прив'язка (перевіряє токен і ліміт тарифу), потім `set srv`,
 * щоб модуль не пішов на наш сервер «у нікуди», якщо прив'язка не вдалась.
 */
import { and, count, eq, gt, lt, sql } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { devices, enrollTokens } from "../db/schema.ts";
import { randomToken, sha256 } from "../lib/crypto.ts";
import { badRequest, conflict, notFound, unauthorized } from "../lib/errors.ts";
import { getOrgWithPlan, requireRole } from "../orgs/service.ts";
import { felicityClaimCode, felicityDeviceId, SN_RE } from "./payload.ts";
import { FELICITY_HW } from "./session.ts";

type Db = PgDatabase<any, any, any>;

export const ENROLL_TTL_MS = 30 * 60_000;
export const ENROLL_MAX_USES = 10;
export const FELICITY_CLOUD = { host: "mq.felicitysolar.com", port: 8883 };

export async function createSetupToken(db: Db, orgId: string, actorId: string, now = Date.now()) {
  await requireRole(db, orgId, actorId, "admin");
  const token = randomToken(24);
  const expiresAt = new Date(now + ENROLL_TTL_MS);
  await db.delete(enrollTokens).where(lt(enrollTokens.expiresAt, new Date(now)));
  await db.insert(enrollTokens).values({ orgId, kind: "felicity", tokenHash: sha256(token), createdBy: actorId, expiresAt });
  return { token, expiresAt };
}

/** Організація за токеном; прострочений чи вичерпаний — 401. */
export async function tokenOrg(db: Db, token: string, now = Date.now()) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw unauthorized("Посилання недійсне");
  const [t] = await db.select().from(enrollTokens).where(and(eq(enrollTokens.tokenHash, sha256(token)), eq(enrollTokens.kind, "felicity")));
  if (!t || t.expiresAt.getTime() < now) throw unauthorized("Посилання прострочене — візьміть нову команду в кабінеті");
  return t;
}

/** Прив'язати модуль за серійником. Повторний виклик для свого ж модуля — ок (скрипт можна перезапускати). */
export async function enrollModule(db: Db, token: string, wifiSN: string, now = Date.now()) {
  const t = await tokenOrg(db, token, now);
  if (!SN_RE.test(wifiSN)) throw badRequest("Незрозумілий серійник модуля", "bad_sn");
  const id = felicityDeviceId(wifiSN);
  const { plan } = await getOrgWithPlan(db, t.orgId);
  const row = await db.transaction(async (tx) => {
    const [used] = await tx.update(enrollTokens).set({ uses: sql`${enrollTokens.uses} + 1` })
      .where(and(eq(enrollTokens.id, t.id), lt(enrollTokens.uses, ENROLL_MAX_USES))).returning({ uses: enrollTokens.uses });
    if (!used) throw unauthorized("Посилання вже використано максимальну кількість разів");
    const [d] = await tx.select().from(devices).where(eq(devices.id, id)).for("update");
    if (d && d.hw !== FELICITY_HW) throw conflict("Цей ідентифікатор належить іншому пристрою", "conflict");
    if (d?.orgId === t.orgId) return d;
    if (d?.orgId) throw conflict("Модуль уже привʼязано до іншої організації", "already_claimed");
    const [{ n }] = await tx.select({ n: count() }).from(devices).where(eq(devices.orgId, t.orgId)) as [{ n: number }];
    const limit = plan.limits.devices ?? 1;
    if (Number(n) >= limit) throw conflict(`Тариф дозволяє ${limit} логер(ів) — більше в тарифі Pro`, "plan_limit");
    const name = d?.name ?? `Felicity ${wifiSN.slice(-6)}`;
    if (d) {
      const [u] = await tx.update(devices).set({ orgId: t.orgId, claimedAt: new Date(now) }).where(eq(devices.id, id)).returning();
      return u!;
    }
    const [c] = await tx.insert(devices).values({
      id, hw: FELICITY_HW, fw: "mqtt", secretHash: "none", claimCodeHash: sha256(felicityClaimCode(wifiSN)),
      name, orgId: t.orgId, claimedAt: new Date(now),
    }).returning();
    return c!;
  });
  return { deviceId: row.id, name: row.name };
}

/** Чи модуль уже вийшов на зв'язок після `since` — скрипт чекає на це після перезапуску модуля. */
export async function enrollStatus(db: Db, token: string, deviceId: string, since: Date, now = Date.now()) {
  const t = await tokenOrg(db, token, now);
  const [d] = await db.select({ online: devices.online, lastSeenAt: devices.lastSeenAt, name: devices.name }).from(devices)
    .where(and(eq(devices.id, deviceId), eq(devices.orgId, t.orgId)));
  if (!d) throw notFound("Пристрій не знайдено");
  const connected = d.online && !!d.lastSeenAt && d.lastSeenAt.getTime() > since.getTime();
  return { connected, name: d.name, lastSeenAt: d.lastSeenAt };
}

/** Скільки модулів прив'язано за чинними токенами організації (для кабінету). */
export async function activeTokens(db: Db, orgId: string, now = Date.now()) {
  return db.select({ expiresAt: enrollTokens.expiresAt, uses: enrollTokens.uses }).from(enrollTokens)
    .where(and(eq(enrollTokens.orgId, orgId), gt(enrollTokens.expiresAt, new Date(now))));
}

const psStr = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Скрипт PowerShell 5.1+ (Windows 10/11 з коробки). Мова — українська, бо його читає власник закладу. */
export function setupScript(o: { api: string; token: string | null; host: string; port: number; expiresAt: Date | null; restore?: boolean }) {
  const target = o.restore ? FELICITY_CLOUD : { host: o.host, port: o.port };
  return `# SunHunter: ${o.restore ? "повернення логера Felicity на сервер Felicity" : "підключення логера Felicity (модуль IOTH2407)"}
# Запускайте на компʼютері в тій самій мережі (Wi-Fi), що й інвертор.${o.expiresAt ? `\n# Посилання дійсне до ${o.expiresAt.toISOString()} (UTC).` : ""}
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$Api = ${psStr(o.api)}; $Token = ${psStr(o.token ?? "")}; $SrvHost = ${psStr(target.host)}; $SrvPort = ${target.port}
$Restore = $${o.restore ? "true" : "false"}; $Port = 53970

function Say([string]$t, [string]$c = 'Gray') { Write-Host $t -ForegroundColor $c }

function Invoke-Felicity([string]$Ip, [string]$Text) {
  $c = New-Object Net.Sockets.TcpClient
  try {
    if (-not $c.ConnectAsync($Ip, $Port).Wait(3000)) { throw 'модуль не відповідає' }
    $s = $c.GetStream(); $s.ReadTimeout = 4000
    $b = [Text.Encoding]::ASCII.GetBytes($Text); $s.Write($b, 0, $b.Length)
    $buf = New-Object byte[] 65536; $ms = New-Object IO.MemoryStream
    $until = (Get-Date).AddSeconds(8)
    while ((Get-Date) -lt $until) {
      try { $n = $s.Read($buf, 0, $buf.Length) } catch { break }
      if ($n -le 0) { break }
      $ms.Write($buf, 0, $n); $s.ReadTimeout = 1000
    }
    return [Text.Encoding]::UTF8.GetString($ms.ToArray())
  } finally { $c.Close() }
}

function Get-Prefixes {
  $ips = @()
  try { $ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop | ForEach-Object { $_.IPAddress }) }
  catch { $ips = @([Net.Dns]::GetHostAddresses([Net.Dns]::GetHostName()) | Where-Object { $_.AddressFamily -eq 'InterNetwork' } | ForEach-Object { $_.ToString() }) }
  $ips | Where-Object { $_ -match '^(10\\.|192\\.168\\.|172\\.(1[6-9]|2[0-9]|3[01])\\.)' } | ForEach-Object { ($_ -split '\\.')[0..2] -join '.' } | Select-Object -Unique
}

function Find-Modules([string]$Prefix) {
  $probes = foreach ($i in 1..254) { $c = New-Object Net.Sockets.TcpClient; [pscustomobject]@{ Ip = "$Prefix.$i"; C = $c; T = $c.ConnectAsync("$Prefix.$i", $Port) } }
  Start-Sleep -Milliseconds 2500
  $found = @($probes | Where-Object { $_.T.Status -eq 'RanToCompletion' -and $_.C.Connected } | ForEach-Object { $_.Ip })
  $probes | ForEach-Object { try { $_.C.Close() } catch {} }
  $found
}

function Get-ApiError($e) {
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

Say ''
Say 'Шукаю модулі Felicity у локальній мережі…' Cyan
$modules = @()
foreach ($p in Get-Prefixes) { Say "  мережа $p.0/24"; $modules += Find-Modules $p }
if ($modules.Count -eq 0) {
  Say 'Модуль не знайдено автоматично.' Yellow
  $ip = Read-Host 'Введіть IP-адресу модуля (є в роутері, пристрій ESP чи Felicity) або Enter, щоб вийти'
  if (-not $ip) { return }
  $modules = @($ip.Trim())
}

foreach ($ip in $modules) {
  Say ''
  try {
    $srv = Invoke-Felicity $ip 'traceCMD::get srv'
    $info = Invoke-Felicity $ip 'wifilocalMonitor:get dev real infor'
  } catch { Say "$ip — не вдалося поговорити з модулем: $($_.Exception.Message)" Red; continue }
  $cur = if ($srv -match 'ok:\\s*([^,\\s]+)\\s*,\\s*(\\d+)') { "$($Matches[1]):$($Matches[2])" } else { '?' }
  $sn = if ($info -match '"wifiSN"\\s*:\\s*"([A-Z][0-9]{8,30})"') { $Matches[1] } else { $null }
  if (-not $sn) { $sn = (Read-Host "$ip — серійник модуля не прочитався. Введіть його з наліпки (починається з I)").Trim().ToUpper() }
  Say "Модуль $sn ($ip), зараз шле дані на $cur" White
  if ($cur -eq "$($SrvHost):$SrvPort") { Say '  вже налаштований на потрібний сервер' Green }
  else {
    $what = if ($Restore) { 'Повернути його на сервер Felicity' } else { 'Підключити його до SunHunter (застосунок FSolar працюватиме далі)' }
    $a = Read-Host "$what? [Т/н]"
    if ($a -match '^(н|n)') { Say '  пропускаю'; continue }
  }
  $deviceId = $null; $since = (Get-Date).ToUniversalTime().ToString('o')
  if (-not $Restore) {
    try { $r = Invoke-Api 'Post' '/api/public/felicity/enroll' @{ wifiSN = $sn }; $deviceId = $r.deviceId; Say "  привʼязано до вашого закладу як «$($r.name)»" Green }
    catch { Say "  не вдалося привʼязати: $(Get-ApiError $_)" Red; continue }
  }
  if ($cur -ne "$($SrvHost):$SrvPort") {
    try { $res = Invoke-Felicity $ip "traceCMD::set srv $SrvHost $SrvPort"; $chk = Invoke-Felicity $ip 'traceCMD::get srv' }
    catch { Say "  модуль не відповів на зміну адреси: $($_.Exception.Message)" Red; continue }
    if ($chk -match [regex]::Escape("$SrvHost,$SrvPort")) { Say "  адресу сервера змінено: $SrvHost $SrvPort" Green }
    else { Say "  модуль не підтвердив зміну: $res $chk" Red; continue }
    Say ''
    Say '  ТЕПЕР вимкніть модуль Felicity з живлення (або вимкніть інвертор) на 10 секунд і увімкніть знову.' Yellow
    Say '  Без цього модуль продовжить працювати зі старим сервером.' Yellow
  }
  if ($Restore -or -not $deviceId) { continue }
  Say '  Чекаю, поки модуль вийде на звʼязок (до 5 хвилин)…' Cyan
  $ok = $false
  for ($i = 0; $i -lt 60 -and -not $ok; $i++) {
    Start-Sleep -Seconds 5
    try { $st = Invoke-Api 'Get' "/api/public/felicity/enroll/$($deviceId)?since=$([uri]::EscapeDataString($since))" $null; $ok = [bool]$st.connected } catch {}
  }
  if ($ok) { Say '  Підключено! Дані вже видно в кабінеті.' Green }
  else { Say '  За 5 хвилин модуль не підключився. Перевірте, що його перезапустили, і запустіть команду ще раз.' Red }
}
Say ''
Say 'Готово.' Cyan
`;
}
