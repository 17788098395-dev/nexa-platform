@echo off
setlocal
cd /d "%~dp0"
echo ============================================
echo   NEXA Digital Human - Local Web Edition
echo ============================================
echo.

netstat -ano | findstr ":8787 " | findstr LISTENING >nul
if %errorlevel%==0 goto ready

echo [..] Starting backend server...
start "NEXA-Backend" /min cmd /c "node server-web.mjs"
set /a TRIES=0
:waitloop
ping -n 3 127.0.0.1 >nul
netstat -ano | findstr ":8787 " | findstr LISTENING >nul
if %errorlevel%==0 goto ready
set /a TRIES+=1
if %TRIES% lss 6 goto waitloop
echo [ERR] Backend failed to start. Run "node server-web.mjs" manually to see errors.
pause
exit /b 1

:ready
echo [OK] Backend is running on port 8787
echo [..] Opening in your default browser...
start "" "http://127.0.0.1:8787/"
echo.
echo ============================================
echo   Opened: http://127.0.0.1:8787/
echo   If the browser did not open, visit the URL above manually.
echo   To stop the server later, run "stop-nexa.bat"
echo ============================================
ping -n 4 127.0.0.1 >nul
endlocal
