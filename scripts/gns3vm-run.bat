@echo off
REM Run a SHELL SCRIPT FILE on the GNS3 VM over SSH. gns3vm-run.bat D:\plutus\scripts\vm\whatever.sh
REM Takes a file, not a command string, on purpose.
setlocal
if not exist "%~dp0lab-secrets.local.bat" (
  echo ERROR: %~dp0lab-secrets.local.bat is missing.
  echo Copy lab-secrets.example.bat to lab-secrets.local.bat and fill it in.
  exit /b 1
)
call "%~dp0lab-secrets.local.bat"
set PLINK="C:\Program Files\PuTTY\plink.exe"
%PLINK% -batch -ssh -hostkey %GNS3_HOSTKEY% -pw %GNS3_VMPASS% %GNS3_VMUSER%@%GNS3_VMHOST% -m %1
endlocal
