#Requires -Version 7.0
param([switch]$Headed)
$ErrorActionPreference = 'Stop'
$credentialPath = Join-Path $env:LOCALAPPDATA 'ImgBedQA/staging-member.dpapi'
if (-not (Test-Path -LiteralPath $credentialPath -PathType Leaf)) {
    throw 'Staging QA credential is not provisioned for this Windows user.'
}
$start = [Diagnostics.ProcessStartInfo]::new()
$start.FileName = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$start.ArgumentList.Add((Join-Path $PSScriptRoot 'staging-qa-browser.mjs'))
$start.ArgumentList.Add($(if ($Headed) { '--headed' } else { '--headless' }))
$start.UseShellExecute = $false
$start.RedirectStandardInput = $true
$start.StandardInputEncoding = [Text.UTF8Encoding]::new($false)
$secret = ConvertTo-SecureString -String (Get-Content -LiteralPath $credentialPath -Raw).Trim()
$child = [Diagnostics.Process]::Start($start)
try {
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    try {
        $child.StandardInput.WriteLine([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr))
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
        $secret.Dispose()
        $child.StandardInput.Close()
    }
    $child.WaitForExit()
    exit $child.ExitCode
} finally {
    $child.Dispose()
}
