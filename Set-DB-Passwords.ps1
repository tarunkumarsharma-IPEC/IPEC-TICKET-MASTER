# Sets the MySQL passwords for the Helpdesk. Run it yourself in PowerShell:
#   powershell -ExecutionPolicy Bypass -File "C:\Users\Admin\Documents\Helpdesk\Set-DB-Passwords.ps1"
# It asks for:
#   1. the current MySQL root password (just press Enter the first time: none is set yet)
#   2. a NEW root password (the MySQL administrator; keep it safe)
#   3. a password for the 'helpdesk' database user (the app uses this one; it is saved in config.json)
# Passwords are typed hidden and never shown.

$ErrorActionPreference = 'Stop'
$mysql = 'C:\Program Files\MySQL\MySQL Server 8.4\bin\mysql.exe'
$cfgPath = Join-Path $PSScriptRoot 'config.json'

function Read-Secret([string]$prompt) {
  $s = Read-Host $prompt -AsSecureString
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}
function Read-NewSecret([string]$what) {
  while ($true) {
    $a = Read-Secret "NEW password for $what (at least 8 characters)"
    if ($a.Length -lt 8) { Write-Host '  Too short, try again.' -ForegroundColor Yellow; continue }
    $b = Read-Secret "Type the same password for $what again"
    if ($a -ceq $b) { return $a }
    Write-Host '  The two entries did not match, try again.' -ForegroundColor Yellow
  }
}
function Sql-Quote([string]$s) { "'" + $s.Replace('\', '\\').Replace("'", "\'") + "'" }

Write-Host ''
Write-Host 'Helpdesk - MySQL password setup' -ForegroundColor Cyan
Write-Host ''
$current = Read-Secret 'Current MySQL root password (press Enter if none is set yet)'
$root = Read-NewSecret 'MySQL root (administrator)'
$app = Read-NewSecret "the 'helpdesk' database user"

$sql = @"
CREATE USER IF NOT EXISTS 'helpdesk'@'localhost' IDENTIFIED BY $(Sql-Quote $app);
CREATE USER IF NOT EXISTS 'helpdesk'@'127.0.0.1' IDENTIFIED BY $(Sql-Quote $app);
ALTER USER 'helpdesk'@'localhost' IDENTIFIED BY $(Sql-Quote $app);
ALTER USER 'helpdesk'@'127.0.0.1' IDENTIFIED BY $(Sql-Quote $app);
GRANT SELECT, INSERT, UPDATE, DELETE ON helpdesk.* TO 'helpdesk'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON helpdesk.* TO 'helpdesk'@'127.0.0.1';
ALTER USER 'root'@'localhost' IDENTIFIED BY $(Sql-Quote $root);
FLUSH PRIVILEGES;
"@

$env:MYSQL_PWD = $current
try {
  $sql | & $mysql -u root --protocol=TCP -h 127.0.0.1
  if ($LASTEXITCODE -ne 0) { throw 'MySQL refused the change. Is the current root password correct?' }
} finally { Remove-Item Env:MYSQL_PWD -ErrorAction SilentlyContinue }

# Save the helpdesk user's password in config.json (database section only)
$text = [IO.File]::ReadAllText($cfgPath)
$json = ($app | ConvertTo-Json)              # a correctly escaped JSON string
$text = [regex]::Replace($text, '("password"\s*:\s*)"(?:[^"\\]|\\.)*"', { param($m) $m.Groups[1].Value + $json }, 1)
[IO.File]::WriteAllText($cfgPath, $text, (New-Object Text.UTF8Encoding($false)))

Write-Host ''
Write-Host 'Done: root password set, helpdesk user created, config.json updated.' -ForegroundColor Green
Write-Host 'Restarting the Helpdesk...'
& cmd /c "`"$PSScriptRoot\Stop-Helpdesk.bat`" quiet"
& wscript "$PSScriptRoot\Helpdesk-Server.vbs"
Start-Sleep -Seconds 4
try {
  $n = (Invoke-RestMethod http://localhost:3000/api/tickets -TimeoutSec 10).Count
  Write-Host "Helpdesk is running on MySQL with $n tickets: http://localhost:3000" -ForegroundColor Green
} catch {
  Write-Host 'The Helpdesk did not answer yet. Tell Claude, who will check the log.' -ForegroundColor Yellow
}
