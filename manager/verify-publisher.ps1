#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{40}$')][string]$ExpectedThumbprint
)

$ErrorActionPreference = 'Stop'
$file = Get-Item -LiteralPath $Executable
if ($file -isnot [IO.FileInfo] -or $file.Extension -ne '.exe') {
    throw 'Expected a Windows executable file.'
}

$signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
if ($signature.Status -ne 'Valid') {
    throw "Windows signature verification failed for $($file.Name) ($($signature.Status))."
}
if ($signature.SignatureType -ne 'Authenticode') {
    throw "An embedded Authenticode signature is required for $($file.Name)."
}
if ($signature.SignerCertificate.Thumbprint -ne $ExpectedThumbprint) {
    throw "The publisher certificate does not match the expected thumbprint for $($file.Name)."
}
if (-not $signature.TimeStamperCertificate) {
    throw "The signature on $($file.Name) has no verified timestamp."
}

[ordered]@{
    thumbprint = $signature.SignerCertificate.Thumbprint
    timestampSignerThumbprint = $signature.TimeStamperCertificate.Thumbprint
} | ConvertTo-Json -Compress
