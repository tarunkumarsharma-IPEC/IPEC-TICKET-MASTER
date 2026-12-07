@echo off
setlocal
echo This removes the Helpdesk auto-start and firewall rule.
echo Your tickets in the "data" folder are NOT deleted.
echo.
choice /m "Continue"
if errorlevel 2 exit /b 0
call "%~dp0Stop-Helpdesk.bat" quiet
del /q "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Helpdesk-Server.vbs" 2>nul
echo Windows will ask for administrator permission to remove the firewall rule - click Yes.
powershell -NoProfile -Command "Start-Process cmd -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '/c netsh advfirewall firewall delete rule name=Helpdesk-3000'" 2>nul
echo.
echo Done. You can now delete this Helpdesk folder (copy the "data" folder first to keep your tickets).
pause
