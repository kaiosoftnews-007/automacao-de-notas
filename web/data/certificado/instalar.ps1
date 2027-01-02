# Programa do certificado - Automação de Notas
# Permite que a extensão diga ao Chrome qual certificado usar na Sefaz DF (só nesse site).
param([switch]$Remover, [string]$Usuario, [switch]$Elevado)
$ErrorActionPreference = 'Stop'
$nome = 'br.com.automacaonotas.certificado'
$pasta = Join-Path $env:ProgramFiles 'AutomacaoNotas\certificado'
$regHost = "HKLM:\SOFTWARE\Google\Chrome\NativeMessagingHosts\$nome"
$regChrome = 'HKLM:\SOFTWARE\Policies\Google\Chrome'
$regCert = "$regChrome\AutoSelectCertificateForUrls"

try {
  if (-not $Elevado) {
    # Guarda quem está usando o Windows: a permissão é só para essa pessoa, mesmo que o administrador seja outro.
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $lista = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Elevado -Usuario $sid"
    if ($Remover) { $lista += ' -Remover' }
    $p = Start-Process powershell.exe -Verb RunAs -ArgumentList $lista -PassThru -Wait
    if ($p.ExitCode -ne 0) { throw 'A instalação não terminou.' }
    if ($Remover) { Write-Host 'Programa removido. Feche e abra o Chrome.' -ForegroundColor Green }
    else { Write-Host 'Pronto. Feche todas as janelas do Chrome, abra de novo e volte na página Certificados do painel.' -ForegroundColor Green }
    exit 0
  }

  $arqId = Join-Path $PSScriptRoot 'extensao-id.txt'
  if ($Remover) {
    $id = ''
    $inst = Join-Path $pasta 'extensao-id.txt'
    if (Test-Path $inst) { $id = (Get-Content $inst -Raw).Trim() }
    if (Test-Path $regCert) {
      Remove-ItemProperty -Path $regCert -Name '7313' -ErrorAction SilentlyContinue
      if ((Get-Item $regCert).ValueCount -eq 0) { Remove-Item $regCert }   # regra de outra pessoa fica
    }
    if ($id -match '^[a-p]{32}$') { Remove-Item "$regChrome\3rdparty\extensions\$id" -Recurse -ErrorAction SilentlyContinue }
    Remove-Item $regHost -Recurse -ErrorAction SilentlyContinue
    Remove-Item $pasta -Recurse -Force -ErrorAction SilentlyContinue
    exit 0
  }

  $id = if (Test-Path $arqId) { (Get-Content $arqId -Raw).Trim() } else { '' }
  if ($id -notmatch '^[a-p]{32}$') { throw 'Falta o código da extensão. Baixe o programa de novo pela página Certificados, neste mesmo computador.' }
  if ($Usuario -notmatch '^S-1-[0-9-]+$') { throw 'Não consegui identificar o usuário do Windows.' }

  # Arquivos em Arquivos de Programas: só administrador altera.
  New-Item -ItemType Directory -Path $pasta -Force | Out-Null
  foreach ($a in 'programa.ps1', 'programa.bat') { Copy-Item (Join-Path $PSScriptRoot $a) (Join-Path $pasta $a) -Force }
  Get-ChildItem $pasta | Unblock-File
  Set-Content -Path (Join-Path $pasta 'extensao-id.txt') -Value $id -Encoding ASCII
  $json = @{ name = $nome; description = 'Automacao de Notas: certificado da Sefaz DF'; path = (Join-Path $pasta 'programa.bat'); type = 'stdio'; allowed_origins = @("chrome-extension://$id/") } | ConvertTo-Json
  [IO.File]::WriteAllText((Join-Path $pasta 'host.json'), $json, (New-Object Text.UTF8Encoding $false))

  New-Item -Path $regHost -Force | Out-Null
  Set-Item -Path $regHost -Value (Join-Path $pasta 'host.json')

  # Só estas duas chaves podem ser alteradas pelo usuário, sem ser administrador.
  $regExt = "$regChrome\3rdparty\extensions\$id\policy"
  foreach ($k in $regCert, $regExt) {
    if (-not (Test-Path $k)) { New-Item -Path $k -Force | Out-Null }
    $acl = Get-Acl $k
    $quem = New-Object Security.Principal.SecurityIdentifier $Usuario
    $acl.AddAccessRule((New-Object Security.AccessControl.RegistryAccessRule($quem, 'QueryValues,SetValue', 'Allow')))
    Set-Acl -Path $k -AclObject $acl
  }
  exit 0
}
catch {
  Write-Host ''
  Write-Host ('Não deu certo: ' + $_.Exception.Message) -ForegroundColor Red
  if ($Elevado) { Read-Host 'Aperte Enter para fechar' | Out-Null }
  exit 1
}
