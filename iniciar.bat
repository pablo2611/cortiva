@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Falta Node.js 20 o superior: https://nodejs.org & goto fin)
if not exist .venv\listo (
  echo Preparando Cortiva. Solo pasa la primera vez y necesita Internet.
  python -m venv .venv || (echo Falta Python 3.10 o superior: https://www.python.org & goto fin)
  .venv\Scripts\python -m pip install -q --disable-pip-version-check -r requirements.txt || (echo No se pudieron instalar los componentes de Python. & goto fin)
  echo ok> .venv\listo
)
if not exist node_modules\express call npm install --omit=dev --no-fund --no-audit || goto fin
echo Para cerrar Cortiva, cierra esta ventana.
node server.js --open
:fin
pause
