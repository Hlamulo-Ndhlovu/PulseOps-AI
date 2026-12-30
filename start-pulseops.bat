@echo off
setlocal
cd /d "%~dp0"

echo Starting PulseOps AI at http://127.0.0.1:5500
start "" "http://127.0.0.1:5500"

where py >nul 2>nul
if %ERRORLEVEL%==0 (
  py -m http.server 5500
  goto :eof
)

where python >nul 2>nul
if %ERRORLEVEL%==0 (
  python -m http.server 5500
  goto :eof
)

echo Python was not found. Install Python 3, then run this file again.
pause
