@echo off
REM Copy a LOCAL DIRECTORY to the GNS3 VM over SCP. gns3vm-push.bat D:\plutus\app\api\src
REM /tmp/api/src Same credential handling as gns3vm-run.bat: read from lab-secrets.local.bat, which
REM is gitignored, and never passed on a.
setlocal
if not exist "%~dp0lab-secrets.local.bat" (
  echo ERROR: %~dp0lab-secrets.local.bat is missing.
  exit /b 1
)
call "%~dp0lab-secrets.local.bat"
set PSCP="C:\Program Files\PuTTY\pscp.exe"
if not exist %PSCP% (
  echo ERROR: pscp.exe not found next to plink. Install the full PuTTY package.
  exit /b 1
)
%PSCP% -batch -r -hostkey %GNS3_HOSTKEY% -pw %GNS3_VMPASS% %1 %GNS3_VMUSER%@%GNS3_VMHOST%:%2
endlocal
