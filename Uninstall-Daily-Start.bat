@echo off
setlocal
echo This removes the "Helpdesk Daily Start" scheduled task.
echo The Helpdesk itself and your data are NOT affected.
echo.
schtasks /Delete /TN "Helpdesk Daily Start" /F
echo.
echo Done.
pause
exit /b 0
