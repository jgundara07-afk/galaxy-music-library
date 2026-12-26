@echo off
rem Galaxy Music Library - portable launcher (starts the bundled Node server and
rem opens an Edge app window). See "Galaxy Music Library.ps1" for options.
setlocal
set "GALAXY_PS1=%~dp0Galaxy Music Library.ps1"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%GALAXY_PS1%" %*
set "GALAXY_EXIT=%ERRORLEVEL%"
if not "%GALAXY_EXIT%"=="0" (
  echo.
  echo Galaxy Music Library exited with code %GALAXY_EXIT%.
  pause
)
exit /b %GALAXY_EXIT%
