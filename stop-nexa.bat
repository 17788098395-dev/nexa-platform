@echo off
setlocal
cd /d "%~dp0"
echo Stopping NEXA backend on port 8787...
set FOUND=0
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8787 " ^| findstr LISTENING') do (
    echo Killing PID %%a
    taskkill /PID %%a /F >nul 2>&1
    set FOUND=1
)
if "%FOUND%"=="0" echo No server was running on port 8787.
echo [OK] Done
ping -n 3 127.0.0.1 >nul
endlocal
