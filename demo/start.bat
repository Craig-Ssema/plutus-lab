@echo off
REM Double-click this about 20 minutes before the presentation.
REM It starts everything in order. Takes about 12 minutes.
title Plutus presentation setup
cd /d D:\plutus

echo.
echo ==== 1 of 6: starting the lab (about 10 minutes, leave it alone) ====
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-lab.ps1

echo.
echo ==== 2 of 6: starting the monitoring and security system ====
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\deploy-monitoring.ps1

echo.
echo ==== 3 of 6: starting the live price feed ====
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-price-feed.ps1

echo.
echo ==== 4 of 6: opening the two browser tunnels (leave both windows open) ====
start "APP TUNNEL - leave open" cmd /k D:\plutus\scripts\open-app-tunnel.bat
start "SECURITY PAGE TUNNEL - leave open" cmd /k D:\plutus\scripts\open-soc-tunnel.bat
timeout /t 5 /nobreak >nul

echo.
echo ==== 5 of 6: opening the app and the security page in the browser ====
start "" "http://localhost:8080"
start "" "http://localhost:8081/admin/soc"

echo.
echo ==== 6 of 6: opening Wireshark and GNS3 ====
start "" "C:\Program Files\Wireshark\Wireshark.exe"
start "" "C:\Program Files\GNS3\gns3.exe"

echo.
echo ====================================================================
echo  DONE. Now do these by hand:
echo    - Scroll up: the first part should end with "done" and the health check passed.
echo    - Browser tab 1 (localhost:8080): sign in as alice@plutus.invalid
echo    - Browser tab 2 (localhost:8081/admin/soc): sign in as admin@plutus.invalid
echo      (password: SEED_USER_PASSWORD in scripts\lab-secrets.local.ps1)
echo    - GNS3: open the Plutus lab project so the topology shows
echo  During the demo, double-click port-scan.bat and insider-attack.bat.
echo ====================================================================
pause
