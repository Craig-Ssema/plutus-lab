@echo off
REM Double-click AFTER the port scan demo, BEFORE the Mallory attack.
title R2 RESET
cd /d D:\plutus
cmd /c "scripts\gns3vm-run.bat scripts\vm\scan-blocking-reset.sh"
echo.
echo Done. You can run insider-attack.bat now.
pause
