# Programa do certificado - Automação de Notas
# Permite que a extensão diga ao Chrome qual certificado usar na Sefaz DF (só nesse site).
param([switch]$Remover, [string]$Usuario, [switch]$Elevado)
$ErrorActionPreference = 'Stop'
$nome = 'br.com.automacaonotas.certificado'
$pasta = Join-Path $env:ProgramFiles 'AutomacaoNotas\certificado'
$regHost = "HKLM:\SOFTWARE\Google\Chrome\NativeMessagingHosts\$nome"
$regChrome = 'HKLM:\SOFTWARE\Policies\Google\Chrome'
$regCert = "$regChrome\AutoSelectCertificateForUrls"
$tarefa = 'AutomacaoNotas-Certificado'
$gp = Join-Path $env:windir 'System32\GroupPolicy'

# O Windows só avisa o Chrome que uma regra mudou se existir pelo menos uma regra local no computador.
# Aqui entra uma regra nossa, que não muda nada. Se já houver regras locais, não mexe nelas.
function Get-Marca {
  $u = [Text.Encoding]::Unicode
  $b = New-Object Collections.Generic.List[byte]
  $b.AddRange([byte[]](0x50, 0x52, 0x65, 0x67, 1, 0, 0, 0))   # cabecalho do Registry.pol
  $b.AddRange($u.GetBytes("[Software\Policies\AutomacaoNotas`0;AvisarChrome`0;"))
  $b.AddRange([BitConverter]::GetBytes([int]4)); $b.AddRange($u.GetBytes(';'))
  $b.AddRange([BitConverter]::GetBytes([int]4)); $b.AddRange($u.GetBytes(';'))
  $b.AddRange([BitConverter]::GetBytes([int]1)); $b.AddRange($u.GetBytes(']'))
  return , $b.ToArray()
}
function Add-Marca([string]$pastaGp) {
  $pol = Join-Path $pastaGp 'Machine\Registry.pol'; $ini = Join-Path $pastaGp 'gpt.ini'
  if ((Test-Path $pol) -and (Get-Item $pol -Force).Length -gt 8) { return $false }   # ja existem regras locais
  $ext = '[{35378EAC-683F-11D2-A89A-00C04FBBCFA2}{D02B1F72-3407-48AE-BA88-E8213C6761F1}]'
  New-Item -ItemType Directory -Path (Split-Path $pol) -Force | Out-Null
  $v = 0; $outras = ''; $mais = @()
  if (Test-Path $ini) {
    foreach ($l in Get-Content $ini) {
      if ($l -match '^\s*Version\s*=\s*(\d+)') { $v = [int64]$Matches[1] }
      elseif ($l -match '^\s*gPCMachineExtensionNames\s*=\s*(.*)$') { $outras = $Matches[1].Trim() }
      elseif ($l.Trim() -and $l -notmatch '^\s*\[General\]') { $mais += $l }
    }
  }
  if ($outras -notmatch '35378EAC-683F-11D2-A89A-00C04FBBCFA2') { $outras = $ext + $outras }
  [IO.File]::WriteAllBytes($pol, (Get-Marca))
  $v = ($v -band 0xFFFF0000) + ((($v -band 0xFFFF) + 1) -band 0xFFFF)   # parte baixa = versao das regras do computador
  [IO.File]::WriteAllText($ini, ((@('[General]', "gPCMachineExtensionNames=$outras") + $mais + @("Version=$v")) -join "`r`n") + "`r`n", [Text.Encoding]::ASCII)
  return $true
}
function Remove-Marca([string]$pastaGp) {
  $pol = Join-Path $pastaGp 'Machine\Registry.pol'
  if ((Test-Path $pol) -and [Convert]::ToBase64String([IO.File]::ReadAllBytes($pol)) -eq [Convert]::ToBase64String((Get-Marca))) { Remove-Item $pol -Force }
}

try {
  if (-not $Elevado) {
    # Guarda quem está usando o Windows: a permissão é só para essa pessoa, mesmo que o administrador seja outro.
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $lista = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Elevado -Usuario $sid"
    if ($Remover) { $lista += ' -Remover' }
    $p = Start-Process powershell.exe -Verb RunAs -ArgumentList $lista -PassThru -Wait
    if ($p.ExitCode -ne 0) { throw 'A instalação não terminou.' }
    if ($Remover) { Write-Host 'Programa removido. Feche e abra o Chrome.' -ForegroundColor Green }
    else {
      # Confere como o usuário comum, do mesmo jeito que o Chrome vai usar.
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $pasta 'programa.ps1') -Testar | Write-Host
      if ($LASTEXITCODE -ne 0) { throw 'O programa foi instalado, mas o teste falhou. Mande um print desta janela.' }
      Write-Host 'Teste OK.' -ForegroundColor Green
      Write-Host 'Pronto. Feche todas as janelas do Chrome, abra de novo e volte na página Certificados do painel.' -ForegroundColor Green
    }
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
    Remove-Marca $gp
    Unregister-ScheduledTask -TaskName $tarefa -Confirm:$false -ErrorAction SilentlyContinue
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
    $acl.AddAccessRule((New-Object Security.AccessControl.RegistryAccessRule($quem, 'ReadKey, SetValue', 'Allow')))
    Set-Acl -Path $k -AclObject $acl
  }

  # Tarefa do Windows que avisa o Chrome na hora. Faz só isso e não recebe nada de fora; o usuário pode mandar rodar.
  Add-Marca $gp | Out-Null
  $acao = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument '/c echo n| gpupdate.exe /target:computer /force'
  $quemRoda = New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest
  $ajustes = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances Queue -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
  Register-ScheduledTask -TaskName $tarefa -Action $acao -Principal $quemRoda -Settings $ajustes -Description 'Avisa o Chrome quando o certificado da Sefaz DF muda.' -Force | Out-Null
  $agenda = New-Object -ComObject Schedule.Service; $agenda.Connect()
  $t = $agenda.GetFolder('\').GetTask($tarefa)
  $t.SetSecurityDescriptor($t.GetSecurityDescriptor(7) + "(A;;GRGX;;;$Usuario)", 0)
  Start-ScheduledTask -TaskName $tarefa
  exit 0
}
catch {
  Write-Host ''
  Write-Host ('Não deu certo: ' + $_.Exception.Message) -ForegroundColor Red
  if ($Elevado) { Read-Host 'Aperte Enter para fechar' | Out-Null }
  exit 1
}
