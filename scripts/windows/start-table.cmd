@echo off
rem Start RENAT Table (double-click). Optional: a work folder as the first argument.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-table.ps1" %*
