@echo off
setlocal
cd /d "%~dp0"
if not exist "%~dp0Helpdesk-Server.vbs" (
  echo Please run Install-Helpdesk.bat first.
  pause
  exit /b 1
)
call "%~dp0Stop-Helpdesk.bat" quiet
wscript "%~dp0Helpdesk-Server.vbs"
timeout /t 3 /nobreak >nul
start "" http://localhost:3000
echo Helpdesk started. It runs in the background - you can close this window.
timeout /t 5 >nul
