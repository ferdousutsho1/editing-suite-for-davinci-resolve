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
