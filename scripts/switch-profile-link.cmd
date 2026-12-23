@echo off
chcp 65001 >nul
setlocal
set "NODE=%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if not exist "%NODE%" (
  echo Node runtime not found: %NODE%
  pause
  exit /b 1
)
echo.
echo ============================================
echo  Switch dsh-kon-fee-widget profile dependency to link:
echo  Make sure DeepSeek Harness is FULLY QUIT first.
echo ============================================
echo.
"%NODE%" "%~dp0switch-profile-link.mjs" %*
echo.
pause
