@echo off
setlocal
cd /d "%~dp0"
if not exist "%~dp0Helpdesk-Server.vbs" (
  echo Please run Install-Helpdesk.bat first.
  pause
  exit /b 1
)
rem Restart the HelpDesk quietly in the background; it opens in the browser with a short "ready" message
start "" wscript "%~dp0Start-Helpdesk.vbs"
exit /b 0
