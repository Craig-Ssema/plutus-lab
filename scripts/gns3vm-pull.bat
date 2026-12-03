@echo off
REM Copy ONE file from the GNS3 VM to this PC (the reverse of gns3vm-push.bat).
REM   gns3vm-pull.bat /tmp/fw1-screen.ppm D:\plutus\scripts\fw1-screen.ppm
setlocal
if not exist "%~dp0lab-secrets.local.bat" (
  echo ERROR: %~dp0lab-secrets.local.bat is missing.
  exit /b 1
)
call "%~dp0lab-secrets.local.bat"
set PSCP="C:\Program Files\PuTTY\pscp.exe"
%PSCP% -batch -hostkey %GNS3_HOSTKEY% -pw %GNS3_VMPASS% %GNS3_VMUSER%@%GNS3_VMHOST%:%1 %2
endlocal
