@echo off
setlocal EnableExtensions

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

if "%CORE_PORT%"=="" set "CORE_PORT=4865"
if "%WEB_PORT%"=="" set "WEB_PORT=10066"
set "OPEN_BROWSER=1"
set "WAIT_AT_END=1"

:parse_args
if "%~1"=="" goto :args_done
if /I "%~1"=="/no-browser" set "OPEN_BROWSER=0"
if /I "%~1"=="--no-browser" set "OPEN_BROWSER=0"
if /I "%~1"=="/no-pause" set "WAIT_AT_END=0"
if /I "%~1"=="--no-pause" set "WAIT_AT_END=0"
shift
goto :parse_args
:args_done

set "TMP_DIR=%ROOT%\.tmp"
set "STATE_PATH=%TMP_DIR%\dev-state.json"
set "KEY_PATH=%TMP_DIR%\dev-api-key.txt"
set "CORE_BIN=%TMP_DIR%\evcod-core-dev.exe"
set "CORE_LOG=%TMP_DIR%\dev-core.log"
set "CORE_ERR=%TMP_DIR%\dev-core.err.log"
set "WEB_LOG=%TMP_DIR%\dev-webui.log"
set "WEB_ERR=%TMP_DIR%\dev-webui.err.log"

echo Starting evcod dev environment...
echo Root: %ROOT%
echo.

where go >nul 2>nul || goto :missing_go
where node >nul 2>nul || goto :missing_node
where npm.cmd >nul 2>nul || goto :missing_npm

if not exist "%TMP_DIR%" mkdir "%TMP_DIR%"
del /q "%CORE_LOG%" "%CORE_ERR%" "%WEB_LOG%" "%WEB_ERR%" 2>nul

echo ==^> Stopping existing dev services on ports %CORE_PORT% and %WEB_PORT%
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /R /C:":%CORE_PORT% .*LISTENING" /C:":%WEB_PORT% .*LISTENING"') do (
  taskkill /PID %%P /T /F >nul 2>nul
)

echo ==^> Installing WebUI dependencies if needed
if not exist "%ROOT%\webui\node_modules" (
  call npm.cmd --prefix "%ROOT%\webui" ci
  if errorlevel 1 goto :failed
)

echo ==^> Building Go core
go -C "%ROOT%\core" build -o "%CORE_BIN%" ./cmd/evcod-core
if errorlevel 1 goto :failed

echo ==^> Preparing API key
"%CORE_BIN%" --db "%STATE_PATH%" key print > "%KEY_PATH%"
if errorlevel 1 goto :failed
set /p API_KEY=<"%KEY_PATH%"
if "%API_KEY%"=="" goto :failed

set "EVCOD_CORE_URL=http://127.0.0.1:%CORE_PORT%"
set "EVCOD_API_KEY=%API_KEY%"

echo ==^> Starting core: http://127.0.0.1:%CORE_PORT%
start "evcod-core" cmd /k call "%CORE_BIN%" --bind 127.0.0.1:%CORE_PORT% --db "%STATE_PATH%" serve ^1^>^>"%CORE_LOG%" ^2^>^>"%CORE_ERR%"

call :wait_http "http://127.0.0.1:%CORE_PORT%/api/system" "%API_KEY%"
if errorlevel 1 goto :failed

echo ==^> Starting WebUI: http://127.0.0.1:%WEB_PORT%
start "evcod-webui" cmd /k cd /d "%ROOT%\webui" ^&^& npm.cmd run dev -- --port %WEB_PORT% --host 127.0.0.1 ^1^>^>"%WEB_LOG%" ^2^>^>"%WEB_ERR%"

call :wait_http "http://127.0.0.1:%WEB_PORT%/" ""
if errorlevel 1 goto :failed

echo.
echo evcod is running.
echo.
echo WebUI:   http://127.0.0.1:%WEB_PORT%
echo Core:    http://127.0.0.1:%CORE_PORT%
echo API key: %API_KEY%
echo.
echo Logs:
echo   Core:  %CORE_LOG%
echo   WebUI: %WEB_LOG%
echo.
echo This window can be closed after startup. To stop services, close the
echo "evcod-core" and "evcod-webui" windows, or run:
echo   taskkill /FI "WINDOWTITLE eq evcod-core*" /T /F
echo   taskkill /FI "WINDOWTITLE eq evcod-webui*" /T /F
echo.
if "%OPEN_BROWSER%"=="1" (
  start "" "http://127.0.0.1:%WEB_PORT%/evcod-launch.html?endpoint=http%%3A%%2F%%2F127.0.0.1%%3A%CORE_PORT%&apiKey=%API_KEY%"
)
if "%WAIT_AT_END%"=="1" pause
exit /b 0

:wait_http
set "WAIT_URL=%~1"
set "WAIT_KEY=%~2"
for /l %%I in (1,1,60) do (
  if "%WAIT_KEY%"=="" (
    curl.exe -fsS "%WAIT_URL%" >nul 2>nul
  ) else (
    curl.exe -fsS -H "Authorization: Bearer %WAIT_KEY%" "%WAIT_URL%" >nul 2>nul
  )
  if not errorlevel 1 exit /b 0
  timeout /t 1 /nobreak >nul
)
echo Timed out waiting for %WAIT_URL%
exit /b 1

:missing_go
echo Missing required command: go
goto :failed

:missing_node
echo Missing required command: node
goto :failed

:missing_npm
echo Missing required command: npm.cmd
goto :failed

:failed
echo.
echo Startup failed. Check logs:
echo   %CORE_LOG%
echo   %CORE_ERR%
echo   %WEB_LOG%
echo   %WEB_ERR%
if "%WAIT_AT_END%"=="1" pause
exit /b 1
