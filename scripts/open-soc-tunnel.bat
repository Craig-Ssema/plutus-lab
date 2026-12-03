@echo off
REM The ANALYST's way into the lab site: use this one for the admin console (/admin/soc) and
REM screenshots.
setlocal
call "%~dp0lab-secrets.local.bat"
set PLINK="C:\Program Files\PuTTY\plink.exe"
echo Analyst tunnel open.  Browse to:  http://localhost:8081/admin/soc
echo Close this window to shut it.
%PLINK% -batch -ssh -N -hostkey %GNS3_HOSTKEY% -pw %GNS3_VMPASS% ^
  -L 8081:10.20.40.6:80 %GNS3_VMUSER%@%GNS3_VMHOST%
endlocal
