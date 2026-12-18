@echo off
rem new-muse for Windows: runs new-muse.mjs (beside this file) with the app's own runtime when this file sits inside an
rem installed New-muse (<app>\resources\cli), else with Node.js from PATH. Arguments and the exit code pass through.
setlocal
set "M4_CLI=%~dp0new-muse.mjs"
set "M4_APP=%~dp0..\..\New-muse.exe"
if exist "%M4_APP%" goto app
where node >nul 2>nul
if errorlevel 1 goto nonode
node "%M4_CLI%" %*
exit /b %ERRORLEVEL%

:app
set ELECTRON_RUN_AS_NODE=1
"%M4_APP%" "%M4_CLI%" %*
exit /b %ERRORLEVEL%

:nonode
echo new-muse: Node.js 20 or newer is needed ^(https://nodejs.org^) - or use the new-muse that comes with the New-muse app. 1>&2
exit /b 1