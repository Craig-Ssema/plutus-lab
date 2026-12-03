@echo off
REM DEMO ATTACK 2.
title ATTACK 2 - Mallory
cd /d D:\plutus
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\run-insider-demo.ps1 -Lead 3
echo.
echo Finished. You can close this window.
pause
