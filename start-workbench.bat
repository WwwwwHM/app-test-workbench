@echo off
chcp 65001 >nul
title APP Test Workbench
setlocal
cd /d "%~dp0"
if not exist "server.mjs" goto missing

rem Find a working real node.exe: PATH node.exe first, then common install dirs.
rem Do not use bare "node": PATH may only contain a broken node.cmd shim.
if defined NODE_EXE if not exist "%NODE_EXE%" set "NODE_EXE="
if not defined NODE_EXE for /f "delims=" %%i in ('where node.exe 2^>nul') do (
  if not defined NODE_EXE (
    "%%i" -v >nul 2>nul && set "NODE_EXE=%%i"
  )
)
if not defined NODE_EXE call :scan_dir "%USERPROFILE%\.workbuddy\binaries\node\versions"
if not defined NODE_EXE call :scan_dir "%LOCALAPPDATA%\Programs\nodejs"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_EXE if exist "D:/nodejs/node.exe" set "NODE_EXE=D:/nodejs/node.exe"
if not defined NODE_EXE goto nonode

if not exist "node_modules\playwright-core" goto nodeps
echo Starting APP test workbench ...
echo Node: %NODE_EXE%
echo Close the workbench window or press Ctrl+C to quit.
"%NODE_EXE%" "server.mjs"
set "EXITCODE=%errorlevel%"
if "%EXITCODE%"=="0" goto end
if "%EXITCODE%"=="3" goto already
echo.
echo Workbench failed to start, exit code %EXITCODE%. See messages above.
pause
goto end
:already
echo.
echo Workbench is already running. Use the existing window; close it first to restart.
pause
goto end
:missing
echo [ERROR] server.mjs not found. Put this .bat in the repository root.
pause
goto end
:nodeps
echo [ERROR] Dependencies not installed. Run "npm install" in this folder first.
pause
goto end
:nonode
echo [ERROR] No usable Node.js (node.exe, v18+) found.
echo Install Node.js and add it to PATH, or set NODE_EXE to node.exe, then retry.
pause
goto end

:scan_dir
rem Scan a dir (itself or version subdirs, newest first) for a working node.exe.
if "%~1"=="" exit /b 0
if exist "%~1\node.exe" (
  "%~1\node.exe" -v >nul 2>nul && set "NODE_EXE=%~1\node.exe"
)
if defined NODE_EXE exit /b 0
if exist "%~1" for /f "delims=" %%v in ('dir /b /ad /o-n "%~1" 2^>nul') do (
  if not defined NODE_EXE if exist "%~1\%%v\node.exe" (
    "%~1\%%v\node.exe" -v >nul 2>nul && set "NODE_EXE=%~1\%%v\node.exe"
  )
)
exit /b 0
:end
endlocal
