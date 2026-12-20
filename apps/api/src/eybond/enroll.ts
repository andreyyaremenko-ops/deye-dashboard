/**
 * Підключення EASUN / SmartESS однією командою. Скрипт у мережі закладу знаходить логер за його вебсторінкою (порт 80, серійник
 * PN), привʼязує токеном і шле один UDP-пакет `set>server` — логер приходить на наш 8899, а постійну адресу записує вже
 * сервер (provision.ts). Так скрипту не треба слухати порт, і фаєрвол Windows не заважає.
 */
import { enrollDevice, PS_API, PS_PREFIXES, PS_PROLOGUE, PS_SAY, psStr, type Db } from "../enroll/common.ts";
import { badRequest } from "../lib/errors.ts";
import { PN_RE } from "./link.ts";
import { setWanted } from "./provision.ts";
import { EYBOND_HW, eybondClaimCode, eybondDeviceId, SMG2_MODEL_ID } from "./session.ts";

const PN_FULL = new RegExp(`^${PN_RE.source}$`);

export async function enrollLogger(db: Db, token: string, pn: string, now = Date.now()) {
  if (!PN_FULL.test(pn)) throw badRequest("Незрозумілий серійник логера", "bad_sn");
  const r = await enrollDevice(db, "eybond", token, { id: eybondDeviceId(pn), hw: EYBOND_HW, fw: "raw", modelId: SMG2_MODEL_ID, name: `EASUN ${pn.slice(-6)}`, claimCode: eybondClaimCode(pn) }, now);
  await setWanted(db, r.deviceId, "attach", now);
  return r;
}

export function eybondScript(o: { api: string; token: string; host: string; port: number; expiresAt: Date }) {
  return `# SunHunter: підключення інвертора EASUN (логер Wi-Fi Plug, застосунок SmartESS)
# Запускайте на компʼютері в тій самій мережі (Wi-Fi), що й інвертор.
# Посилання дійсне до ${o.expiresAt.toISOString()} (UTC).
${PS_PROLOGUE}$Api = ${psStr(o.api)}; $Token = ${psStr(o.token)}; $SrvHost = ${psStr(o.host)}; $SrvPort = ${o.port}

${PS_SAY}# Серійник логера з його власної вебсторінки; $null — це інший пристрій
function Get-LoggerPn([string]$Ip) {
  $c = New-Object Net.Sockets.TcpClient
  try {
    if (-not $c.ConnectAsync($Ip, 80).Wait(2000)) { return $null }
    $s = $c.GetStream(); $s.ReadTimeout = 2500
    $b = [Text.Encoding]::ASCII.GetBytes("GET /cjson/system_para.json HTTP/1.1\`r\`nHost: $Ip\`r\`nConnection: close\`r\`n\`r\`n"); $s.Write($b, 0, $b.Length)
    $buf = New-Object byte[] 4096; $text = ''; $until = (Get-Date).AddSeconds(4)
    while ((Get-Date) -lt $until -and $text.Length -lt 16384) {
      try { $n = $s.Read($buf, 0, $buf.Length) } catch { break }
      if ($n -le 0) { break }
      $text += [Text.Encoding]::ASCII.GetString($buf, 0, $n)
      if ($text -cmatch '"1"\\s*:\\s*"([A-Z][A-Z0-9]{13,19})"') { return $Matches[1] }
    }
  } catch {} finally { $c.Close() }
  return $null
}

${PS_PREFIXES}function Find-Web([string]$Prefix) {
  $probes = foreach ($i in 1..254) { $c = New-Object Net.Sockets.TcpClient; [pscustomobject]@{ Ip = "$Prefix.$i"; C = $c; T = $c.ConnectAsync("$Prefix.$i", 80) } }
  Start-Sleep -Milliseconds 2500
  $found = @($probes | Where-Object { $_.T.Status -eq 'RanToCompletion' -and $_.C.Connected } | ForEach-Object { $_.Ip })
  $probes | ForEach-Object { try { $_.C.Close() } catch {} }
  $found
}

function Send-ToServer([string]$Ip, [string]$SrvIp) {
  $u = New-Object Net.Sockets.UdpClient
  try { $b = [Text.Encoding]::ASCII.GetBytes("set>server=$($SrvIp):$($SrvPort);"); [void]$u.Send($b, $b.Length, $Ip, 58899) } finally { $u.Close() }
}

${PS_API}$srvIp = @([Net.Dns]::GetHostAddresses($SrvHost) | Where-Object { $_.AddressFamily -eq 'InterNetwork' } | ForEach-Object { $_.ToString() })[0]
if (-not $srvIp) { Say "Не вдалося знайти адресу сервера $SrvHost" Red; return }

Say ''
Say 'Шукаю логер EASUN у локальній мережі…' Cyan
$loggers = @()
foreach ($p in Get-Prefixes) {
  Say "  мережа $p.0/24"
  foreach ($ip in @(Find-Web $p)) { $pn = Get-LoggerPn $ip; if ($pn) { $loggers += [pscustomobject]@{ Ip = $ip; Pn = $pn } } }
}
if ($loggers.Count -eq 0) {
  Say 'Логер не знайдено автоматично.' Yellow
  $ip = Read-Host 'Введіть IP-адресу логера (є в роутері, пристрій Wi-Fi.DTU) або Enter, щоб вийти'
  if (-not $ip) { return }
  $pn = Get-LoggerPn $ip.Trim()
  if (-not $pn) { Say "$ip — це не логер EASUN / SmartESS або він не відповідає" Red; return }
  $loggers = @([pscustomobject]@{ Ip = $ip.Trim(); Pn = $pn })
}

foreach ($l in $loggers) {
  Say ''
  Say "Логер $($l.Pn) ($($l.Ip))" White
  $a = Read-Host 'Підключити його до SunHunter? Адресу сервера в логері буде змінено, повернути можна в кабінеті [Т/н]'
  if ($a -match '^(н|n)') { Say '  пропускаю'; continue }
  $since = (Get-Date).ToUniversalTime().ToString('o')
  try { $r = Invoke-Api 'Post' '/api/public/eybond/enroll' @{ pn = $l.Pn }; Say "  привʼязано до вашого закладу як «$($r.name)»" Green }
  catch { Say "  не вдалося привʼязати: $(Get-ApiError $_)" Red; continue }
  Say '  Перемикаю логер і чекаю, поки він вийде на звʼязок (зазвичай до хвилини)…' Cyan
  $st = $null; $ok = $false
  for ($i = 0; $i -lt 36 -and -not $ok; $i++) {
    # пакет міг загубитись, тому повторюємо, поки логер не прийшов
    if ($i % 12 -eq 0) { try { Send-ToServer $l.Ip $srvIp } catch { Say "  пакет не надіслано: $($_.Exception.Message)" Yellow } }
    Start-Sleep -Seconds 5
    try { $st = Invoke-Api 'Get' "/api/public/eybond/enroll/$($r.deviceId)?since=$([uri]::EscapeDataString($since))" $null; $ok = [bool]$st.connected -and ([bool]$st.permanent -or [bool]$st.error) } catch {}
  }
  if ($ok -and $st.permanent) { Say '  Підключено! Дані вже видно в кабінеті.' Green }
  elseif ($st -and $st.error) { Say "  Логер на звʼязку лише тимчасово: $($st.error)" Yellow }
  else { Say '  За 3 хвилини логер не підключився. Вимкніть його з живлення на 10 секунд і запустіть команду ще раз.' Red }
}
Say ''
Say 'Готово.' Cyan
`;
}
