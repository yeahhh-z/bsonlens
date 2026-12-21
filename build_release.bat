@echo off
setlocal
cd /d "%~dp0"
set "ROOT=%~dp0"
set "PY=py"
python --version >nul 2>nul && set "PY=python"

call "%ROOT%build_desktop.bat"
if errorlevel 1 exit /b 1
call "%ROOT%build_installer.bat"
if errorlevel 1 exit /b 1
"%PY%" "%ROOT%build_release_meta.py"
if errorlevel 1 exit /b 1

echo.
echo Release build complete. Upload these files to GitHub Releases:
set "APP_VERSION="
set /p APP_VERSION=<"%ROOT%VERSION%"
echo   release\BsonLens-Setup-%APP_VERSION%-x64.exe
echo   release\BsonLens_Windows_x64.zip
echo   release\SHA256SUMS.txt
echo   release\BsonLens-Update.json
exit /b 0