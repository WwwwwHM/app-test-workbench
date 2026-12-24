@echo off
chcp 65001 >nul
title Ant Afu Workbench
setlocal
set "WORKBENCH_CONFIG=%~dp0workbench.config.json"
call "%~dp0..\..\start-workbench.bat"
