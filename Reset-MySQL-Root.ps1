# Resets the MySQL root password (MySQL Server 8.4, Windows service MySQL84) when it has been forgotten.
# Run:  powershell -ExecutionPolicy Bypass -File "C:\Users\Admin\Documents\Helpdesk\Reset-MySQL-Root.ps1"
#
# What it does:
#   1. asks for the new root password twice (typing is hidden);
#   2. stops the MySQL84 service;
#   3. starts MySQL once with a one-line reset file that sets the new password;
#   4. checks the new password works by using it to shut that MySQL down again;
#   5. deletes the reset file and starts the MySQL84 service normally.
# No data is changed. The Helpdesk is unavailable for about a minute and reconnects by itself.
# It needs administrator rights and asks for them (Windows "Yes / No" prompt).

$ErrorActionPreference = 'Stop'
$Service = 'MySQL84'
$Bin     = 'C:\Program Files\MySQL\MySQL Server 8.4\bin'
$Ini     = 'C:\ProgramData\MySQL\MySQL Server 8.4\my.ini'

# ---------- Run as administrator ----------
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
  Write-Host 'Asking Windows for administrator rights...' -ForegroundColor Cyan
  Start-Process powershell -Verb RunAs -ArgumentList @('-NoProfile', '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"")
  return
}

function Read-Secret([string]$prompt) {
  $s = Read-Host $prompt -AsSecureString
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}
function Test-Port3306 {
  $c = New-Object Net.Sockets.TcpClient
  try { $c.Connect('127.0.0.1', 3306); $true } catch { $false } finally { $c.Close() }
}
$utf8 = New-Object Text.UTF8Encoding $false

Write-Host ''
Write-Host 'Reset the MySQL root password' -ForegroundColor Cyan
Write-Host 'The Helpdesk will be unavailable for about a minute while MySQL restarts.'
Write-Host ''

foreach ($f in "$Bin\mysqld.exe", "$Bin\mysql.exe", $Ini) { if (-not (Test-Path $f)) { throw "Not found: $f" } }
if (-not (Get-Service $Service -ErrorAction SilentlyContinue)) { throw "The Windows service $Service was not found." }

# ---------- New password ----------
while ($true) {
  $p1 = Read-Secret 'New MySQL root password (at least 8 characters)'
  if ($p1.Length -lt 8) { Write-Host '  It must be at least 8 characters. Try again.' -ForegroundColor Yellow; continue }
  $p2 = Read-Secret 'Type the new password again'
  if ($p1 -cne $p2) { Write-Host '  The two entries did not match. Try again.' -ForegroundColor Yellow; continue }
  break
}
$p2 = $null

$tmp     = Join-Path $env:TEMP ('mysql-reset-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp | Out-Null
$initSql = Join-Path $tmp 'reset.sql'
$client  = Join-Path $tmp 'client.cnf'
$log     = Join-Path $tmp 'mysqld.log'
$proc    = $null
$ok      = $false
try {
  # The reset file: one ALTER USER line ( \ and ' escaped for SQL )
  $sqlPw = $p1.Replace('\', '\\').Replace("'", "\'")
  [IO.File]::WriteAllText($initSql, "ALTER USER 'root'@'localhost' IDENTIFIED BY '$sqlPw';`n", $utf8)
  # A client settings file, used only to check the new password ( \ and " escaped )
  $cnfPw = $p1.Replace('\', '\\').Replace('"', '\"')
  [IO.File]::WriteAllText($client, "[client]`nuser=root`npassword=`"$cnfPw`"`n", $utf8)
  $sqlPw = $null; $cnfPw = $null

  Write-Host '1/4  Stopping MySQL...' -ForegroundColor Cyan
  Stop-Service $Service -Force
  (Get-Service $Service).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(60))
  for ($i = 0; $i -lt 20 -and (Test-Port3306); $i++) { Start-Sleep 1 }
  if (Test-Port3306) { throw 'Something is still using port 3306 after stopping MySQL.' }

  Write-Host '2/4  Starting MySQL once with the reset file...' -ForegroundColor Cyan
  $proc = Start-Process -FilePath "$Bin\mysqld.exe" -PassThru -WindowStyle Hidden `
    -ArgumentList @("--defaults-file=`"$Ini`"", "--init-file=`"$($initSql.Replace('\', '/'))`"", '--console') `
    -RedirectStandardError $log
  for ($i = 0; $i -lt 90 -and -not $proc.HasExited -and -not (Test-Port3306); $i++) { Start-Sleep 1 }
  if ($proc.HasExited -or -not (Test-Port3306)) {
    throw "MySQL did not start with the reset file. Details:`n$((Get-Content $log -Tail 15) -join "`n")"
  }
  $errs = Select-String -Path $log -Pattern '\[ERROR\]'
  if ($errs) { throw "MySQL reported a problem with the reset:`n$(($errs | ForEach-Object Line) -join "`n")" }

  Write-Host '3/4  Checking the new password...' -ForegroundColor Cyan
  & "$Bin\mysql.exe" "--defaults-extra-file=$client" --protocol=TCP -h 127.0.0.1 -e 'SHUTDOWN' 2>$null
  if ($LASTEXITCODE -ne 0) { throw 'Signing in to MySQL with the new password failed, so the reset could not be confirmed. Run this script again.' }
  if (-not $proc.WaitForExit(60000)) { throw 'MySQL did not shut down after the check.' }
  $ok = $true
}
catch {
  Write-Host ''
  Write-Host "Problem: $($_.Exception.Message)" -ForegroundColor Red
}
finally {
  if ($proc -and -not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue; Start-Sleep 3 }
  # The reset files hold the password: always delete them
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  $p1 = $null
  Write-Host '4/4  Starting the MySQL84 service again...' -ForegroundColor Cyan
  try {
    Start-Service $Service
    (Get-Service $Service).WaitForStatus('Running', [TimeSpan]::FromSeconds(60))
  } catch {
    Write-Host "Could not start $Service : $($_.Exception.Message)" -ForegroundColor Red
  }
}

Write-Host ''
if ($ok) {
  Write-Host 'Done. The MySQL root password has been changed.' -ForegroundColor Green
  Write-Host 'Keep it somewhere safe. The Helpdesk itself does not use it and reconnects by itself.'
} else {
  Write-Host 'The root password was NOT changed. MySQL has been started again as normal.' -ForegroundColor Yellow
}
Write-Host "MySQL service: $((Get-Service $Service).Status)"
