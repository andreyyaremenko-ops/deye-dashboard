/**
 * Підключення логера Felicity без ручного `traceCMD`: адмін бере в кабінеті одноразову команду
 * PowerShell, скрипт у мережі закладу знаходить модулі (TCP 53970), прив'язує їх до організації
 * токеном і перемикає модуль на наш сервер. Консоль модуля доступна лише з локальної мережі, тож
 * сервер сам цього зробити не може — лише видати скрипт і прийняти результат.
 *
 * Порядок у скрипті навмисний: спершу прив'язка (перевіряє токен і ліміт тарифу), потім `set srv`,
 * щоб модуль не пішов на наш сервер «у нікуди», якщо прив'язка не вдалась.
 */
import { enrollDevice, PS_API, PS_PREFIXES, PS_PROLOGUE, PS_SAY, psStr, type Db } from "../enroll/common.ts";
import { badRequest } from "../lib/errors.ts";
import { felicityClaimCode, felicityDeviceId, SN_RE } from "./payload.ts";
import { FELICITY_HW } from "./session.ts";

export const FELICITY_CLOUD = { host: "mq.felicitysolar.com", port: 8883 };

/** Прив'язати модуль за серійником. */
export async function enrollModule(db: Db, token: string, wifiSN: string, now = Date.now()) {
  if (!SN_RE.test(wifiSN)) throw badRequest("Незрозумілий серійник модуля", "bad_sn");
  return enrollDevice(db, "felicity", token, { id: felicityDeviceId(wifiSN), hw: FELICITY_HW, fw: "mqtt", name: `Felicity ${wifiSN.slice(-6)}`, claimCode: felicityClaimCode(wifiSN) }, now);
}

/** Скрипт PowerShell 5.1+ (Windows 10/11 з коробки). Мова — українська, бо його читає власник закладу. */
export function setupScript(o: { api: string; token: string | null; host: string; port: number; expiresAt: Date | null; restore?: boolean }) {
  const target = o.restore ? FELICITY_CLOUD : { host: o.host, port: o.port };
  return `# SunHunter: ${o.restore ? "повернення логера Felicity на сервер Felicity" : "підключення логера Felicity (модуль IOTH2407)"}
# Запускайте на компʼютері в тій самій мережі (Wi-Fi), що й інвертор.${o.expiresAt ? `\n# Посилання дійсне до ${o.expiresAt.toISOString()} (UTC).` : ""}
${PS_PROLOGUE}$Api = ${psStr(o.api)}; $Token = ${psStr(o.token ?? "")}; $SrvHost = ${psStr(target.host)}; $SrvPort = ${target.port}
$Restore = $${o.restore ? "true" : "false"}; $Port = 53970

${PS_SAY}function Invoke-Felicity([string]$Ip, [string]$Text) {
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

${PS_PREFIXES}function Find-Modules([string]$Prefix) {
  $probes = foreach ($i in 1..254) { $c = New-Object Net.Sockets.TcpClient; [pscustomobject]@{ Ip = "$Prefix.$i"; C = $c; T = $c.ConnectAsync("$Prefix.$i", $Port) } }
  Start-Sleep -Milliseconds 2500
  $found = @($probes | Where-Object { $_.T.Status -eq 'RanToCompletion' -and $_.C.Connected } | ForEach-Object { $_.Ip })
  $probes | ForEach-Object { try { $_.C.Close() } catch {} }
  $found
}

${PS_API}Say ''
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
