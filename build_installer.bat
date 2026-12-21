@echo off
setlocal
cd /d "%~dp0"
set "ROOT=%~dp0"

set "ISCC="
if exist "%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe" set "ISCC=%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe"
if not defined ISCC if exist "C:\Program Files (x86)\Inno Setup 6\ISCC.exe" set "ISCC=C:\Program Files (x86)\Inno Setup 6\ISCC.exe"
if not defined ISCC if exist "C:\Program Files\Inno Setup 6\ISCC.exe" set "ISCC=C:\Program Files\Inno Setup 6\ISCC.exe"

if not defined ISCC goto no_iscc
if not exist "dist\BsonLens\BsonLens.exe" goto no_exe
if not exist "%ROOT%VERSION" goto no_version
set "APP_VERSION="
set /p APP_VERSION=<"%ROOT%VERSION%"
if not defined APP_VERSION goto no_version
if not exist "release" mkdir "release"

"%ISCC%" /DMyAppVersion=%APP_VERSION% "installer\BsonLens.iss"
if errorlevel 1 exit /b 1

echo.
echo Build complete: %ROOT%release\BsonLens-Setup-%APP_VERSION%-x64.exe
exit /b 0

:no_iscc
echo Inno Setup 6 ISCC.exe not found. Please install Inno Setup 6 first.
exit /b 1

:no_exe
echo dist\BsonLens\BsonLens.exe not found. Please run build_desktop.bat first.
exit /b 1

:no_version
echo VERSION file not found or empty.
exit /b 1