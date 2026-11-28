<#
Descricao geral: instala a fase 2 preservando os arquivos anteriores em backup.
Data de criacao: 28/11/2026. Versao: 2.0.0. Copyright: Clayton Silva.
#>
param([string]$Destino = 'C:\Users\ASUS\OneDrive\Arquivo_pessoal\GitHub\claytonjasilva.github.io\viagem')
$ErrorActionPreference = 'Stop'
$Origem = $PSScriptRoot
if (-not (Test-Path -LiteralPath $Destino -PathType Container)) {
    throw "Pasta de destino nao encontrada: $Destino. Nenhum arquivo foi alterado."
}
$Arquivos = @('Planejamento_Geral_Viagem.html','viagem-sw.js','viagem_core.js','viagem_storage.js','viagem_execucao.js','viagem_execucao.css','linha_base.json')
foreach ($Nome in $Arquivos) {
    if (-not (Test-Path -LiteralPath (Join-Path $Origem $Nome) -PathType Leaf)) { throw "Arquivo ausente no pacote: $Nome. Extraia o ZIP completo antes de instalar." }
}
$Identificador = Get-Date -Format 'yyyy-MM-dd_HH-mm-ss-fff'
$PastaBackup = Join-Path $Destino "backups\antes_fase2_$Identificador"
New-Item -ItemType Directory -Path $PastaBackup -Force | Out-Null
$Manifesto = @()
# Primeiro preserva todos os alvos existentes. So depois inicia as substituicoes.
foreach ($Nome in $Arquivos) {
    $Alvo = Join-Path $Destino $Nome
    if (Test-Path -LiteralPath $Alvo -PathType Leaf) {
        $Copia = Join-Path $PastaBackup $Nome
        Copy-Item -LiteralPath $Alvo -Destination $Copia -Force
        $Antes = (Get-FileHash -LiteralPath $Alvo -Algorithm SHA256).Hash
        $Salvo = (Get-FileHash -LiteralPath $Copia -Algorithm SHA256).Hash
        if ($Antes -ne $Salvo) { throw "Falha na verificacao do backup de $Nome. Instalacao interrompida antes da substituicao." }
        $Manifesto += "$Nome | SHA256 $Antes"
    }
}
# Inclui a copia da fase 1 preservada durante o desenvolvimento, sem apagar backups anteriores.
$BackupOriginal = Join-Path $Origem 'backups\Planejamento_Geral_Viagem_BACKUP_2026-11-28_Fase1.html'
if (Test-Path -LiteralPath $BackupOriginal) {
    $AlvoOriginal = Join-Path $Destino 'backups\Planejamento_Geral_Viagem_BACKUP_2026-11-28_Fase1.html'
    if (-not (Test-Path -LiteralPath $AlvoOriginal)) { Copy-Item -LiteralPath $BackupOriginal -Destination $AlvoOriginal }
}
$Manifesto | Set-Content -LiteralPath (Join-Path $PastaBackup 'arquivos_preservados.txt') -Encoding UTF8
foreach ($Nome in $Arquivos) {
    $Fonte = [IO.Path]::GetFullPath((Join-Path $Origem $Nome))
    $Alvo = [IO.Path]::GetFullPath((Join-Path $Destino $Nome))
    if ($Fonte -ne $Alvo) { Copy-Item -LiteralPath $Fonte -Destination $Alvo -Force }
    if ((Get-FileHash -LiteralPath $Fonte -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $Alvo -Algorithm SHA256).Hash) { throw "A copia de $Nome nao foi concluida corretamente. Os arquivos anteriores estao em $PastaBackup" }
}
Write-Host ''
Write-Host 'Fase 2 instalada na pasta local.' -ForegroundColor Green
Write-Host "Backup anterior: $PastaBackup"
Write-Host 'O instalador nao faz commit nem push. Publique as alteracoes pelo seu fluxo habitual do GitHub.'
Write-Host 'Link: https://claytonjasilva.github.io/viagem/Planejamento_Geral_Viagem.html'
