@echo off
REM Double-click after the presentation, BEFORE shutting the computer down.
title Shutting the lab down
cd /d D:\plutus
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\stop-lab.ps1
echo.
echo Lab is down. Now you can shut the computer down.
pause
