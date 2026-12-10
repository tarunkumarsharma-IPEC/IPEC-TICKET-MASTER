@echo off
setlocal
title Helpdesk Setup - Inderprastha Engineering College
cd /d "%~dp0"
set "APPDIR=%~dp0"

echo ==============================================================
echo   Helpdesk Ticket System - Setup
echo   Inderprastha Engineering College
echo ==============================================================
echo.

rem ---------- Step 1: find Node.js ----------
echo [1/5] Checking for Node.js...
call :findnode
if defined NODE goto :checkversion

echo       Node.js is not installed. Installing Node.js LTS now...
where winget >nul 2>nul
if errorlevel 1 goto :manualnode
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
call :findnode
if defined NODE goto :checkversion

:manualnode
echo.
echo       Node.js could not be installed automatically.
echo       The Node.js download page will now open in your browser.
echo       Download the "LTS" Windows Installer (.msi), install it with
echo       the default options, then run Install-Helpdesk.bat again.
start "" https://nodejs.org/en/download
echo.
pause
exit /b 1

:checkversion
"%NODE%" -e "process.exit(+process.versions.node.split('.')[0]<18?1:0)"
if errorlevel 1 (
  echo       Your Node.js is older than version 18. Please install the
  echo       latest LTS version from https://nodejs.org and run setup again.
  pause
  exit /b 1
)
echo       Found Node.js at "%NODE%", version:
"%NODE%" -v
echo.

rem ---------- Step 2: stop any copy already running ----------
echo [2/5] Stopping any Helpdesk server already running...
call "%APPDIR%Stop-Helpdesk.bat" quiet
echo.

rem ---------- Step 3: launcher and auto-start ----------
echo [3/5] Setting the Helpdesk to start automatically when Windows starts...
> "%APPDIR%Helpdesk-Server.vbs" echo Set sh = CreateObject("WScript.Shell")
rem keep-running.js starts server.js, logs to data\server.log and restarts it if it stops
>> "%APPDIR%Helpdesk-Server.vbs" echo sh.Run """%NODE%"" ""%APPDIR%keep-running.js""", 0, False
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
copy /y "%APPDIR%Helpdesk-Server.vbs" "%STARTUP%\Helpdesk-Server.vbs" >nul
if errorlevel 1 (
  echo       Could not add to Startup. Use Start-Helpdesk.bat after each restart.
) else (
  echo       Done. The server will start on its own each time this PC starts.
)
echo.

rem ---------- Step 4: firewall and web address ----------
echo [4/5] Allowing other computers to reach the Helpdesk (port 3000).
echo       Windows will ask for administrator permission - click Yes.
powershell -NoProfile -Command "Start-Process cmd -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '/c netsh advfirewall firewall delete rule name=Helpdesk-3000 & netsh advfirewall firewall add rule name=Helpdesk-3000 dir=in action=allow protocol=TCP localport=3000 profile=private,domain'" 2>nul
if errorlevel 1 (
  echo       Permission was not given. Only this PC can open the Helpdesk
  echo       until setup is run again and Yes is clicked.
) else (
  echo       Done.
)

set "IP="
for /f "delims=" %%i in ('powershell -NoProfile -Command "(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1).IPAddress" 2^>nul') do set "IP=%%i"
echo.

rem ---------- Step 5: start ----------
echo [5/5] Starting the Helpdesk...
wscript "%APPDIR%Helpdesk-Server.vbs"
timeout /t 3 /nobreak >nul
start "" http://localhost:3000

echo.
echo ==============================================================
echo   Setup complete.
echo.
echo   On this PC open:        http://localhost:3000
if defined IP echo   From other computers:   http://%IP%:3000
echo.
echo   Next: put the real department and management email
echo   addresses in config.json (see the Installation Guide).
echo ==============================================================
echo.
pause
exit /b 0

:findnode
set "NODE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE set "NODE=%%i"
if not defined NODE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE=%ProgramFiles%\nodejs\node.exe"
exit /b 0
