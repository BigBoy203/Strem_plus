@echo off
rem Double-click to set up Strem+ on this PC. Opens a window that asks a few questions
rem (installer\window.ps1). Run it again any time to update Strem+ or change your choices.
rem No goto or labels here: they break when a GitHub ZIP gives this file LF line endings.
if exist "%~dp0installer\window.ps1" if exist "%~dp0manual\Strem+\ffmpeg\ffmpeg.exe" (
  start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0installer\window.ps1"
  exit /b 0
)
echo.
echo  This file can't work from inside the ZIP.
echo.
echo  1. Close this, right-click the ZIP and choose "Extract All".
echo  2. Open the new folder and double-click SETUP.cmd there.
echo.
if not defined STREMPLUS_NOPAUSE pause
exit /b 1
