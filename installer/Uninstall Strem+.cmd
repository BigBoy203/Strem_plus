@echo off
rem Removes Strem+ from this PC. Stremio Enhanced and your downloaded videos stay.
copy /y "%~dp0uninstall.ps1" "%TEMP%\strem-plus-uninstall.ps1" >nul || exit /b 1
cd /d "%TEMP%"
start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%TEMP%\strem-plus-uninstall.ps1" -Dir "%~dp0."
