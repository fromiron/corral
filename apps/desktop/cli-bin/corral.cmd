@echo off
setlocal EnableExtensions DisableDelayedExpansion
"%~dp0..\node.exe" "%~dp0..\server\cli\src\main.js" %*
exit /b %ERRORLEVEL%
