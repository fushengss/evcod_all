@echo off
setlocal EnableExtensions

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

if "%CORE_PORT%"=="" set "CORE_PORT=4865"
set "OPEN_BROWSER=1"
set "WAIT_AT_END=1"
set "SKIP_BUILD=0"

:parse_args
if "%~1"=="" goto :args_done
if /I "%~1"=="/no-browser" set "OPEN_BROWSER=0"
if /I "%~1"=="--no-browser" set "OPEN_BROWSER=0"
if /I "%~1"=="/no-pause" set "WAIT_AT_END=0"
if /I "%~1"=="--no-pause" set "WAIT_AT_END=0"
if /I "%~1"=="/skip-build" set "SKIP_BUILD=1"
if /I "%~1"=="--skip-build" set "SKIP_BUILD=1"
shift
goto :parse_args
:args_done

set "TMP_DIR=%ROOT%\.tmp"
set "STATE_PATH=%TMP_DIR%\evcod-state.json"
set "KEY_PATH=%TMP_DIR%\api-key.txt"
set "CORE_LOG=%TMP_DIR%\core.log"
set "CORE_ERR=%TMP_DIR%\core.err.log"
set "SOURCE_MODE=0"

if exist "%ROOT%\core\cmd\evcod-core" set "SOURCE_MODE=1"
if "%SOURCE_MODE%"=="1" (
  set "CORE_BIN=%TMP_DIR%\evcod-core.exe"
  set "WEBUI_DIR=%ROOT%\webui\dist"
) else (
  set "CORE_BIN=%ROOT%\evcod-core.exe"
  set "WEBUI_DIR=%ROOT%\webui"
)

if exist "%ROOT%\..\evcod_warp\evcod-warp.cmd" set "PATH=%ROOT%\..\evcod_warp;%PATH%"
if exist "%ROOT%\evcod_warp\evcod-warp.cmd" set "PATH=%ROOT%\evcod_warp;%PATH%"
set "PATH=%ROOT%;%PATH%"

echo Starting evcod...
echo Root: %ROOT%
echo.

if not exist "%TMP_DIR%" mkdir "%TMP_DIR%"
del /q "%CORE_LOG%" "%CORE_ERR%" 2>nul

if "%SOURCE_MODE%"=="1" (
  where go >nul 2>nul || goto :missing_go
  where node >nul 2>nul || goto :missing_node
  where npm.cmd >nul 2>nul || goto :missing_npm

  if not exist "%ROOT%\webui\node_modules" (
    echo ==^> Installing WebUI dependencies
    call npm.cmd --prefix "%ROOT%\webui" ci
    if errorlevel 1 goto :failed
  )

  if "%SKIP_BUILD%"=="0" (
    echo ==^> Building WebUI
    call npm.cmd --prefix "%ROOT%\webui" run build
    if errorlevel 1 goto :failed
  )

  echo ==^> Building Go core
  go -C "%ROOT%\core" build -o "%CORE_BIN%" ./cmd/evcod-core
  if errorlevel 1 goto :failed
)

if not exist "%CORE_BIN%" goto :missing_core
if not exist "%WEBUI_DIR%\index.html" goto :missing_webui

echo ==^> Stopping existing evcod service on port %CORE_PORT%
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /R /C:":%CORE_PORT% .*LISTENING"') do (
  taskkill /PID %%P /T /F >nul 2>nul
)

echo ==^> Preparing API key
"%CORE_BIN%" --db "%STATE_PATH%" key print > "%KEY_PATH%"
if errorlevel 1 goto :failed
set /p API_KEY=<"%KEY_PATH%"
if "%API_KEY%"=="" goto :failed

set "EVCOD_CORE_URL=http://127.0.0.1:%CORE_PORT%"
set "EVCOD_API_KEY=%API_KEY%"
set "EVCOD_WEBUI_DIR=%WEBUI_DIR%"

echo ==^> Starting evcod on http://127.0.0.1:%CORE_PORT%
start "evcod" cmd /k call "%CORE_BIN%" --bind 127.0.0.1:%CORE_PORT% --db "%STATE_PATH%" --webui-dir "%WEBUI_DIR%" serve ^1^>^>"%CORE_LOG%" ^2^>^>"%CORE_ERR%"

call :wait_http "http://127.0.0.1:%CORE_PORT%/api/system" "%API_KEY%"
if errorlevel 1 goto :failed

echo.
echo evcod is running.
echo.
echo WebUI:   http://127.0.0.1:%CORE_PORT%
echo Core:    http://127.0.0.1:%CORE_PORT%
echo API key: %API_KEY%
echo.
echo Logs:
echo   Core:  %CORE_LOG%
echo   Error: %CORE_ERR%
echo.
echo To stop evcod, close the "evcod" window, or run:
echo   taskkill /FI "WINDOWTITLE eq evcod*" /T /F
echo.
if "%OPEN_BROWSER%"=="1" (
  start "" "http://127.0.0.1:%CORE_PORT%/evcod-launch.html?endpoint=http%%3A%%2F%%2F127.0.0.1%%3A%CORE_PORT%&apiKey=%API_KEY%"
)
if "%WAIT_AT_END%"=="1" pause
exit /b 0

:wait_http
set "WAIT_URL=%~1"
set "WAIT_KEY=%~2"
for /l %%I in (1,1,60) do (
  curl.exe -fsS -H "Authorization: Bearer %WAIT_KEY%" "%WAIT_URL%" >nul 2>nul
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

:missing_core
echo Missing evcod core binary: %CORE_BIN%
goto :failed

:missing_webui
echo Missing built WebUI: %WEBUI_DIR%\index.html
echo Run without --skip-build in a source checkout, or build a portable package first.
goto :failed

:failed
echo.
echo Startup failed. Check logs:
echo   %CORE_LOG%
echo   %CORE_ERR%
if "%WAIT_AT_END%"=="1" pause
exit /b 1
