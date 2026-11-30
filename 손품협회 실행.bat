@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 손품협회 - 이 창을 닫으면 사이트도 꺼집니다
echo.
echo  손품협회를 여는 중입니다. 이 검은 창은 켜 둔 채로 쓰세요.
echo.
set PY=
where python >nul 2>nul && set PY=python
if not defined PY where py >nul 2>nul && set PY=py
if not defined PY goto nopy
start "" cmd /c "timeout /t 2 >nul & start http://localhost:8123/index.html"
%PY% -m http.server 8123
goto end
:nopy
echo  파이썬이 설치되어 있지 않아요. https://www.python.org 에서 설치한 뒤 다시 실행해 주세요.
pause
:end
