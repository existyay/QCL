param([switch]$Trust)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$buildDir = Join-Path $root 'apps\desktop\build'
$pfx = Join-Path $buildDir 'qcl-self-signed.pfx'
$passwordFile = Join-Path $buildDir 'qcl-self-signed.password'
New-Item -ItemType Directory -Force $buildDir | Out-Null

function New-RandomPassword {
  $bytes = [byte[]]::new(32)
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  return [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

$password = $env:QCL_SIGN_PFX_PASSWORD
if (-not $password -and (Test-Path $passwordFile)) {
  $password = (Get-Content -LiteralPath $passwordFile -Raw).Trim()
}
$passwordGenerated = $false
if (-not $password) {
  if (Test-Path $pfx) {
    throw 'Existing signing certificate found but no password available. Set QCL_SIGN_PFX_PASSWORD or restore the ignored password file.'
  }
  $password = New-RandomPassword
  $passwordGenerated = $true
}

if (-not (Test-Path $pfx)) {
  $cert = New-SelfSignedCertificate `
    -Type CodeSigningCert `
    -Subject 'CN=QCL Self-Signed, O=QCL, C=CN' `
    -FriendlyName 'QCL Self-Signed Code Signing' `
    -CertStoreLocation 'Cert:\CurrentUser\My' `
    -KeyUsage DigitalSignature `
    -KeyExportPolicy Exportable `
    -KeyAlgorithm RSA `
    -KeyLength 3072 `
    -HashAlgorithm SHA256 `
    -NotAfter (Get-Date).AddYears(5)
  $secure = ConvertTo-SecureString -String $password -Force -AsPlainText
  Export-PfxCertificate -Cert $cert -FilePath $pfx -Password $secure | Out-Null
  if ($passwordGenerated) {
    Set-Content -LiteralPath $passwordFile -Value $password -NoNewline -Encoding utf8
  }
  Write-Host "[sign] generated self-signed certificate: $($cert.Thumbprint)"
} else {
  Write-Host "[sign] using existing self-signed certificate: $pfx"
  $cert = Get-ChildItem 'Cert:\CurrentUser\My' |
    Where-Object { $_.Subject -eq 'CN=QCL Self-Signed, O=QCL, C=CN' -and $_.HasPrivateKey } |
    Sort-Object NotAfter -Descending |
    Select-Object -First 1
}

if ($Trust) {
  if (-not $cert) {
    throw 'Cannot find the QCL self-signed certificate in Cert:\CurrentUser\My'
  }
  $cer = Join-Path $buildDir 'qcl-self-signed.cer'
  Export-Certificate -Cert $cert -FilePath $cer | Out-Null
  Import-Certificate -FilePath $cer -CertStoreLocation 'Cert:\CurrentUser\Root' | Out-Null
  Import-Certificate -FilePath $cer -CertStoreLocation 'Cert:\CurrentUser\TrustedPublisher' | Out-Null
  Write-Host "[sign] trusted self-signed certificate in CurrentUser Root and TrustedPublisher"
}

$env:CSC_LINK = $pfx
$env:CSC_KEY_PASSWORD = $password

Push-Location $root
try {
  npm run dist:win -w @qcl/desktop
  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }

  $installer = Get-ChildItem (Join-Path $root 'release') -Filter 'QCL Setup *.exe' | Sort-Object LastWriteTime | Select-Object -Last 1
  $portable = Get-ChildItem (Join-Path $root 'release') -Filter 'QCL Portable *.exe' | Sort-Object LastWriteTime | Select-Object -Last 1
  $msix = Get-ChildItem (Join-Path $root 'release') -Filter 'QCL-*.msix' | Sort-Object LastWriteTime | Select-Object -Last 1
  $binary = Join-Path $root 'release\win-unpacked\qcl.exe'
  $targets = @($installer.FullName, $portable.FullName, $msix.FullName, $binary)
  foreach ($file in $targets) {
    $signature = Get-AuthenticodeSignature -FilePath $file
    if (-not $signature.SignerCertificate) {
      throw "Windows binary is not signed: $file"
    }
    Write-Host "[sign] $file -> $($signature.Status) / $($signature.SignerCertificate.Subject)"
  }
} finally {
  Pop-Location
}
