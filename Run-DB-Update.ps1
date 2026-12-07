# Applies a SQL update file to the helpdesk database. Asks for the MySQL root password (hidden).
#   powershell -ExecutionPolicy Bypass -File Run-DB-Update.ps1 auth.sql
# With no file name it applies update-block-room.sql (the December 2026 Block/Room update).
param([string]$File = 'update-block-room.sql')
$mysql = 'C:\Program Files\MySQL\MySQL Server 8.4\bin\mysql.exe'
$sql = (Join-Path $PSScriptRoot $File).Replace('\', '/')
Write-Host ''
Write-Host "Helpdesk database update: $File" -ForegroundColor Cyan
& $mysql -u root -p --protocol=TCP -h 127.0.0.1 helpdesk -e "source $sql"
if ($LASTEXITCODE -eq 0) { Write-Host 'Database updated successfully.' -ForegroundColor Green }
else { Write-Host 'The update did not complete (see the message above).' -ForegroundColor Yellow }
