@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set "ROOT=%~dp0"
set "PY=py"
python --version >nul 2>nul && set "PY=python"
"%PY%" --version >nul 2>nul
if errorlevel 1 (
  echo Python 3 not found. Please install Python 3 and add it to PATH.
  exit /b 1
)
set "VENV=%TEMP%\mqs_pack_venv"
if not exist "%VENV%\Scripts\python.exe" (
  "%PY%" -m venv "%VENV%" || exit /b 1
)
if not exist "%ROOT%build" mkdir "%ROOT%build"
"%VENV%\Scripts\python.exe" -m pip install --disable-pip-version-check -q pymongo pywebview pyinstaller || exit /b 1
"%VENV%\Scripts\pyinstaller.exe" --noconfirm --clean --windowed --name BsonLens --onedir ^
  --icon "%ROOT%assets\app.ico" ^
  --distpath "%ROOT%dist" ^
  --workpath "%TEMP%\mqs_pyinstaller_work" ^
  --specpath "%ROOT%build" ^
  --add-data "%ROOT%index.html;." ^
  --add-data "%ROOT%VERSION;." ^
  --add-data "%ROOT%assets;assets" ^
  --hidden-import pymongo --hidden-import bson ^
  "%ROOT%bsonlens_desktop.py"
if errorlevel 1 exit /b 1
echo.
echo Build complete: %ROOT%dist\BsonLens\BsonLens.exe
endlocal