# Conversa com a extensão (o Chrome abre este programa quando ela chama).
#  listar: certificados instalados no Windows deste usuário (só nome, CNPJ/CPF, emissor e validade; nunca a chave).
#  usar:   grava qual certificado o Chrome usa no site da Sefaz DF. O site é fixo aqui: a extensão não escolhe outro.
$ErrorActionPreference = 'Stop'
$versao = 1
$site = 'https://[*.]fazenda.df.gov.br'
$regChrome = 'HKLM:\SOFTWARE\Policies\Google\Chrome'

function Get-Certificados {
  $loja = New-Object Security.Cryptography.X509Certificates.X509Store('My', 'CurrentUser')
  $loja.Open('ReadOnly')
  try {
    foreach ($c in $loja.Certificates) {
      if (-not $c.HasPrivateKey) { continue }
      $nome = $c.GetNameInfo('SimpleName', $false)
      if ($nome -notmatch ':([0-9A-Z]{12}\d{2}|\d{11})\s*$') { continue }
      [pscustomobject]@{ id = $c.Thumbprint; doc = $Matches[1]; nome = $nome; emissor = $c.GetNameInfo('SimpleName', $true)
        validade = $c.NotAfter.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }
    }
  } finally { $loja.Close() }
}
function Set-Regra($cert, [string]$vez) {
  $idExt = (Get-Content (Join-Path $PSScriptRoot 'extensao-id.txt') -Raw).Trim()
  $regra = [ordered]@{ pattern = $site; filter = [ordered]@{ SUBJECT = @{ CN = $cert.nome }; ISSUER = @{ CN = $cert.emissor } } } | ConvertTo-Json -Compress -Depth 5
  Set-ItemProperty -Path "$regChrome\AutoSelectCertificateForUrls" -Name '7313' -Value $regra -Type String
  # Sinal que a extensão lê: quando ele muda, o Chrome já carregou a regra nova.
  $sinal = "$regChrome\3rdparty\extensions\$idExt\policy"
  Set-ItemProperty -Path $sinal -Name 'id' -Value $cert.id -Type String
  Set-ItemProperty -Path $sinal -Name 'vez' -Value $vez -Type String
}
function Update-Chrome {
  # Pede ao Windows para avisar o Chrome agora. Se não avisar, o próprio Chrome relê as regras a cada 15 minutos.
  foreach ($alvo in 'computer', 'user') {
    try { Start-Process gpupdate.exe -ArgumentList "/target:$alvo" -WindowStyle Hidden } catch { }
  }
}
function Get-Resposta($m) {
  switch ($m.acao) {
    'listar' { return @{ versao = $versao; certificados = @(Get-Certificados) } }
    'usar' {
      if ("$($m.id)" -notmatch '^[0-9A-Fa-f]{40}$' -or "$($m.vez)" -notmatch '^\d{1,20}$') { throw 'Pedido inválido.' }
      $c = @(Get-Certificados | Where-Object { $_.id -eq $m.id })[0]
      if (-not $c) { throw 'Este certificado não está instalado neste computador.' }
      Set-Regra $c "$($m.vez)" | Out-Null
      Update-Chrome | Out-Null
      return @{ versao = $versao; ok = $true }
    }
    default { throw 'Ação desconhecida.' }
  }
}
function Read-Bytes($s, [int]$n) {
  $b = New-Object byte[] $n; $i = 0
  while ($i -lt $n) { $l = $s.Read($b, $i, $n - $i); if ($l -le 0) { return $null }; $i += $l }
  return , $b
}

$entrada = [Console]::OpenStandardInput(); $saida = [Console]::OpenStandardOutput()
$tam = Read-Bytes $entrada 4
if (-not $tam) { exit 0 }
$n = [BitConverter]::ToInt32($tam, 0)
if ($n -le 0 -or $n -gt 65536) { exit 1 }
try { $r = Get-Resposta ([Text.Encoding]::UTF8.GetString((Read-Bytes $entrada $n)) | ConvertFrom-Json) }
catch { $r = @{ erro = $_.Exception.Message } }
$b = [Text.Encoding]::UTF8.GetBytes(($r | ConvertTo-Json -Compress -Depth 5))
$saida.Write([BitConverter]::GetBytes([int]$b.Length), 0, 4); $saida.Write($b, 0, $b.Length); $saida.Flush()
