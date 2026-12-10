@echo off
rem Start the tool gateway (7801) and the LM Studio forwarder (1235).
rem Credentials are read from tools\env.local if present; copy env.local.example first.
cd /d "%~dp0.."

if exist "tools\env.local" (
  for /f "usebackq tokens=1,* delims==" %%a in ("tools\env.local") do set "%%a=%%b"
)

start "mmbox-gateway" node tools\tool-gateway.mjs --port 7801
start "mmbox-forward" node tools\tcp-forward.mjs --listen 0.0.0.0:1235 --target 127.0.0.1:1234

echo.
echo   gateway  http://0.0.0.0:7801
echo   forward  0.0.0.0:1235  ->  127.0.0.1:1234
echo.
echo Keep both windows open while using the app.
pause
