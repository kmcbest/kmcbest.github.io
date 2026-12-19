@echo off
chcp 65001 >nul
set PYTHONIOENCODING=utf-8
cd /d "%~dp0"
echo Starting TFTF Truth Source Server (SQLite + Upstash)...
echo Open: http://127.0.0.1:8788/truth_source.html
python truth_source_server.py
pause
