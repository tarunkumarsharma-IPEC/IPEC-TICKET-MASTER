@echo off
setlocal
cd /d "%~dp0"
title Helpdesk - Start every morning

echo ==============================================================
echo   Helpdesk - start automatically every morning at 9:00 AM
echo ==============================================================
echo.
echo This adds a Windows scheduled task called "Helpdesk Daily Start".
echo Every day at 9:00 AM (while this PC is switched on) it runs
echo Start-Helpdesk.vbs: the Helpdesk starts quietly in the background ^(no black
echo window^) and opens with a short "ready" message.
echo.

schtasks /Create /TN "Helpdesk Daily Start" /TR "wscript.exe \"%~dp0Start-Helpdesk.vbs\"" /SC DAILY /ST 09:00 /F
if errorlevel 1 (
  echo.
  echo Could not create the task. Try running this file as Administrator
  echo ^(right-click it, choose "Run as administrator"^).
  echo.
  pause
  exit /b 1
)

echo.
echo Done. The Helpdesk will start on its own at 9:00 AM each day.
echo.
echo NOTE:
echo  - The PC must be switched on at 9:00 AM. Windows cannot start
echo    a PC that is turned off.
echo  - As set up, it starts once you are logged in to Windows. To make
echo    it start even at the login screen, open Task Scheduler, open the
echo    "Helpdesk Daily Start" task, and on the General tab choose
echo    "Run whether user is logged on or not" (Windows will ask for
echo    your password once).
echo  - To remove this later, run: Uninstall-Daily-Start.bat
echo.
pause
exit /b 0
