@echo off
rem Stop keep-running.js first (otherwise it starts the server again), then the server itself
powershell -NoProfile -Command "foreach ($f in 'keep-running.js','server.js') { Get-CimInstance Win32_Process -Filter 'Name=''node.exe''' | Where-Object { $_.CommandLine -like ('*Helpdesk*' + $f + '*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force } }" >nul 2>nul
if /i "%~1"=="quiet" exit /b 0
echo Helpdesk stopped.
timeout /t 3 >nul
