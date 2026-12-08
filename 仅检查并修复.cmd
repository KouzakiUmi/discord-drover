@echo off
setlocal
set "droverNode=%ProgramFiles%\nodejs\node.exe"
if not exist "%droverNode%" set "droverNode=node.exe"
"%droverNode%" "%~dp0voice-udp\launch.cjs" --repair-only
if errorlevel 1 (
  echo.
  echo See README.md for recovery.
  pause
  exit /b 1
)
exit /b 0
