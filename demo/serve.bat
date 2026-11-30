@echo off
cd /d "%~dp0"
echo Formulaire de demo : http://localhost:5500/caq-demo.html
python -m http.server 5500
