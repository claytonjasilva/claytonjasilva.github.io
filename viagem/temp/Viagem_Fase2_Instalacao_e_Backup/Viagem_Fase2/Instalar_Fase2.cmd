@echo off
REM Descricao geral: executa a instalacao local com backup antes das substituicoes.
REM Data de criacao: 28/11/2026. Versao: 2.0.0. Copyright: Clayton Silva.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Instalar_Fase2.ps1"
if errorlevel 1 (
 echo.
 echo A instalacao nao terminou. Leia a mensagem acima antes de tentar novamente.
)
pause
