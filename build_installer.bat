@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

set "ISCC="
if exist "%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe" set "ISCC=%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe"
if not defined ISCC if exist "C:\Program Files (x86)\Inno Setup 6\ISCC.exe" set "ISCC=C:\Program Files (x86)\Inno Setup 6\ISCC.exe"
if not defined ISCC if exist "C:\Program Files\Inno Setup 6\ISCC.exe" set "ISCC=C:\Program Files\Inno Setup 6\ISCC.exe"

if not defined ISCC (
  echo Inno Setup 6 ISCC.exe not found. Please install Inno Setup 6 first.
  exit /b 1
)
if not exist "dist\BsonLens\BsonLens.exe" (
  echo dist\BsonLens\BsonLens.exe not found. Please run build_desktop.bat first.
  exit /b 1
)
if not exist "release" mkdir "release"

"%ISCC%" "installer\BsonLens.iss"
if errorlevel 1 exit /b 1

echo.
echo Build complete: %~dp0release\BsonLens-Setup-1.0.0-x64.exe
endlocal