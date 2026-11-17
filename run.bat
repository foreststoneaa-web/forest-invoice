@echo off
REM Start the server on Windows. Reachable from your iPhone at http://<PC-IP>:8000
cd /d %~dp0
if not exist .venv ( py -3 -m venv .venv )
call .venv\Scripts\activate.bat
pip install -q -r requirements.txt
for /f "usebackq tokens=1,* delims==" %%a in (".env") do ( if not "%%a"=="" if not "%%a:~0,1%"=="#" set "%%a=%%b" )
uvicorn app.main:app --host 0.0.0.0 --port 8000
