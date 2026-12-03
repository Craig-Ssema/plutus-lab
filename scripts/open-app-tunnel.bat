@echo off
REM Open the lab in a browser from Windows.
setlocal
call "%~dp0lab-secrets.local.bat"
set PLINK="C:\Program Files\PuTTY\plink.exe"
echo Tunnel open.  Browse to:  http://localhost:8080
echo Close this window to shut it.
%PLINK% -batch -ssh -N -hostkey %GNS3_HOSTKEY% -pw %GNS3_VMPASS% ^
  -L 8080:10.20.10.10:80 %GNS3_VMUSER%@%GNS3_VMHOST%
endlocal
