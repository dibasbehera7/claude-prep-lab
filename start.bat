@echo off
setlocal
cd /d "%~dp0"

echo ========================================================
echo   Claude Certifications Exam Prep Lab (Offline Studio)
echo   CCAO-F  ^|  CCDV-F  ^|  CCAR-P  ^|  CCDV-P
echo ========================================================

if not exist ".venv\Scripts\python.exe" (
    echo [1/3] Creating Python virtual environment ^(.venv^)...
    python -m venv .venv
    if errorlevel 1 (
        echo ERROR: Could not create .venv. Make sure Python 3.10+ is installed and on PATH.
        pause
        exit /b 1
    )
)

".venv\Scripts\python.exe" -c "import openpyxl, docx" >nul 2>&1
if errorlevel 1 (
    echo [2/3] Installing offline export packages ^(openpyxl, python-docx^)...
    ".venv\Scripts\python.exe" -m pip install --upgrade pip >nul
    ".venv\Scripts\python.exe" -m pip install openpyxl python-docx
    if errorlevel 1 (
        echo ERROR: Failed to install openpyxl / python-docx.
        pause
        exit /b 1
    )
)

if not exist "data\questions\index.json" (
    echo [INFO] Building question bank index...
    ".venv\Scripts\python.exe" scripts\build_bank.py
)

echo [3/3] Starting local offline server on http://127.0.0.1:8766 ...
start "" "http://127.0.0.1:8766"
".venv\Scripts\python.exe" server.py --port 8766

endlocal
