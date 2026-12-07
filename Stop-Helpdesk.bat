@echo off
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter 'Name=''node.exe''' | Where-Object { $_.CommandLine -like '*Helpdesk*server.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" >nul 2>nul
if /i "%~1"=="quiet" exit /b 0
echo Helpdesk stopped.
timeout /t 3 >nul
