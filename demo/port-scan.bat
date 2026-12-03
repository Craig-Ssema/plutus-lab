@echo off
REM DEMO ATTACK 1.
title ATTACK 1 - port scan
cd /d D:\plutus
cmd /c "scripts\gns3vm-run.bat scripts\vm\port-scan-demo.sh"
echo.
echo Finished. You can close this window.
pause
