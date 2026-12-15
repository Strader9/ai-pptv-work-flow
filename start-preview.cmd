@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found in PATH.
  pause
  exit /b 1
)
node scripts\build.mjs
if errorlevel 1 (
  echo Preview build failed.
  pause
  exit /b 1
)
node --env-file-if-exists=.env.local --experimental-sqlite scripts\preview.mjs --open
echo.
echo Preview stopped. Close this window when done.
pause
