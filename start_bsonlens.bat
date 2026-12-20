@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set "PY=py"
python --version >nul 2>nul && set "PY=python"
"%PY%" --version >nul 2>nul
if errorlevel 1 (
  echo Python 3 not found. Please install Python 3 and add it to PATH.
  pause
  exit /b 1
)
"%PY%" mongo_query_server.py --open
echo.
pause