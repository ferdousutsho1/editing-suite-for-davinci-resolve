#Requires -Version 7
# Builds dist\EditingSuite-Setup-<version>.exe with Inno Setup 6 and writes its .sha256 next to it.
# Usage: pwsh -File scripts/build-installer.ps1 [-Version x.y.z]   (default: plugin/package.json version)
param([string]$Version)
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
if (-not $Version) {
    $Version = (Get-Content -Raw -LiteralPath (Join-Path $repoRoot 'plugin\package.json') | ConvertFrom-Json).version
}
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must be x.y.z, got '$Version'" }

$candidates = @(
    (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'),
    (Join-Path $env:ProgramFiles 'Inno Setup 6\ISCC.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe')
)
$iscc = $candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
if (-not $iscc) { throw "ISCC.exe not found. Install Inno Setup 6 (winget install --id JRSoftware.InnoSetup -e). Looked in:`n$($candidates -join "`n")" }

# Untracked or gitignored files under plugin/ would be shipped (the installer packs the working tree,
# minus the [Files] excludes). Warn, don't fail.
$excluded = { param($p) $p -like 'plugin/ui/dev/*' -or $p -eq 'plugin/ui/preview.html' -or $p -eq 'plugin/WorkflowIntegration.node' }
$extra = git -C $repoRoot status --porcelain --ignored --untracked-files=all -- plugin |
    Where-Object { $_ -like '`?`? *' -or $_ -like '!! *' } |
    ForEach-Object { $_.Substring(3) } |
    Where-Object { -not (& $excluded $_) }
if ($extra) { Write-Warning "Untracked or gitignored files under plugin/ will be shipped:`n$($extra -join "`n")" }

$iss = Join-Path $repoRoot 'installer\EditingSuite.iss'
& $iscc "/DAppVersion=$Version" $iss
if ($LASTEXITCODE -ne 0) { throw "ISCC failed with exit code $LASTEXITCODE" }

$name = "EditingSuite-Setup-$Version.exe"
$exe  = Join-Path $repoRoot "dist\$name"
if (-not (Test-Path -LiteralPath $exe)) { throw "ISCC reported success but $exe is missing" }

$hex = (Get-FileHash -Algorithm SHA256 -LiteralPath $exe).Hash.ToLowerInvariant()
$sha = "$exe.sha256"
[System.IO.File]::WriteAllText($sha, "$hex  $name`n", (New-Object System.Text.UTF8Encoding($false)))

Write-Host "Installer: $exe"
Write-Host "Checksum:  $sha"
