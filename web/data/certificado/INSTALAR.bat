@echo off
cd /d "%~dp0"
if not exist "%~dp0instalar.ps1" (
  echo Extraia o ZIP inteiro antes de executar.
  pause
  exit /b 1
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0instalar.ps1"
pause
