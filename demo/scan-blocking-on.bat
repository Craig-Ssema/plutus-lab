@echo off
REM Double-click BEFORE typing nmap in kali-01.
title R2 ON
cd /d D:\plutus
cmd /c "scripts\gns3vm-run.bat scripts\vm\scan-blocking-on.sh"
echo.
echo Now type the nmap command in kali-01. Close this window any time.
pause
