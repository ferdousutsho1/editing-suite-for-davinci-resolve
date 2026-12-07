#Requires -Version 7
# Installs the Editing Suite plugin into DaVinci Resolve (dev install via junction).
$ErrorActionPreference = 'Stop'

$repoRoot   = Split-Path -Parent $PSScriptRoot
$pluginDir  = Join-Path $repoRoot 'plugin'
$bmdSupport = Join-Path $env:ProgramData 'Blackmagic Design\DaVinci Resolve\Support'
$nodeSrc    = Join-Path $bmdSupport 'Developer\Workflow Integrations\Examples\SamplePlugin\WorkflowIntegration.node'
$pluginsDir = Join-Path $bmdSupport 'Workflow Integration Plugins'
$link       = Join-Path $pluginsDir 'com.editingsuite.resolve'

if (-not (Test-Path $nodeSrc)) { throw "WorkflowIntegration.node not found at $nodeSrc" }
Copy-Item -LiteralPath $nodeSrc -Destination (Join-Path $pluginDir 'WorkflowIntegration.node') -Force
Write-Host "Copied WorkflowIntegration.node into $pluginDir"

if (-not (Test-Path $pluginsDir)) { New-Item -ItemType Directory -Path $pluginsDir | Out-Null }

# A real install from the Inno Setup installer is replaced by the dev junction: uninstall it silently first.
# The AppId must match installer\EditingSuite.iss. A 64-bit-mode install registers in the native key.
$appId = '{F1361532-46DD-49F3-BC16-C0DD3F5AA5CA}_is1'
$uninstallKeys = @(
    "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\$appId",
    "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\$appId"
)
foreach ($key in $uninstallKeys) {
    if (-not (Test-Path -LiteralPath $key)) { continue }
    $uninstaller = (Get-ItemProperty -LiteralPath $key).UninstallString
    if (-not $uninstaller) { continue }
    $uninstaller = $uninstaller.Trim('"')
    Write-Host "Uninstalling the installed Editing Suite ($uninstaller)..."
    Start-Process -FilePath $uninstaller -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART' -Wait
    # The Inno uninstaller hands off to a temp copy of itself; wait until it has removed its key.
    $deadline = (Get-Date).AddSeconds(120)
    while ((Test-Path -LiteralPath $key) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
    if (Test-Path -LiteralPath $key) { throw "The Editing Suite uninstaller did not finish. Uninstall it from Settings > Apps, then run this again." }
    # Then until the plugin folder is gone or no longer a real folder (the uninstaller removes it last).
    $deadline = (Get-Date).AddSeconds(60)
    # Get-Item can race the uninstaller removing the folder: $null means gone.
    $isRealFolder = { $i = Get-Item -LiteralPath $link -Force -ErrorAction SilentlyContinue; $i -and -not $i.LinkType }
    while ((& $isRealFolder) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
    if (& $isRealFolder) { throw "$link exists and is a real folder, not a junction. Remove it manually." }
    Write-Host "Uninstalled."
}

if (Test-Path -LiteralPath $link) {
    $item = Get-Item -LiteralPath $link -Force
    if ($item.LinkType -eq 'Junction') {
        # Remove only the junction itself; Directory.Delete(path, $false) does not touch the target's contents.
        [System.IO.Directory]::Delete($link, $false)
    } else {
        throw "$link exists and is a real folder, not a junction. Remove it manually."
    }
}

New-Item -ItemType Junction -Path $link -Target $pluginDir | Out-Null
Write-Host "Junction created: $link -> $pluginDir"
Write-Host "Restart DaVinci Resolve, then open Workspace > Workflow Integrations > Editing Suite."
