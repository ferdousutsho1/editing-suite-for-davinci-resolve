# One-command release: bumps the three version files, runs the tests, builds the installer, commits,
# tags, pushes and publishes a GitHub release (installer, checksum and latest.json).
# Usage: pwsh -File scripts/release.ps1 -Version x.y.z [-Notes <text>] [-NoEdit] [-DryRun]
#   -DryRun  does everything up to and including the build and latest.json (written to dist\), then restores
#            the version files; it commits, tags, pushes and publishes nothing, and never opens notepad.
#   -NoEdit  skips the notepad step in a real run and uses the notes as generated (or as given by -Notes).
param(
    [Parameter(Mandatory = $true)][string]$Version,
    [string]$Notes,
    [switch]$NoEdit,
    [switch]$DryRun
)
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $repoRoot
$tag = "v$Version"
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Invoke-Git { & git @args; if ($LASTEXITCODE -ne 0) { throw "git $($args -join ' ') failed (exit $LASTEXITCODE)" } }

# ---- 1. Checks: nothing is changed before all of these pass ----
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Version must be X.Y.Z, got '$Version'" }

if (git status --porcelain) { throw 'Working tree is not clean. Commit or stash your changes first.' }

$branch = (git rev-parse --abbrev-ref HEAD).Trim()
if ($branch -ne 'main') { throw "Releases are cut from main, but the current branch is '$branch'." }

$pluginPkg = Join-Path $repoRoot 'plugin\package.json'
$current = (Get-Content -Raw -LiteralPath $pluginPkg | ConvertFrom-Json).version
if ([version]$Version -le [version]$current) { throw "Version $Version must be greater than the current version $current." }

if (git tag --list $tag) { throw "Tag $tag already exists." }

$null = git remote get-url origin 2>$null
$hasRemote = ($LASTEXITCODE -eq 0)
if (-not $hasRemote) {
    if ($DryRun) { Write-Warning "No 'origin' remote is configured; a real release would refuse to start." }
    else { throw "No 'origin' remote is configured (git remote get-url origin failed). Add one before releasing." }
}
if (-not $DryRun -and -not (Get-Command gh -ErrorAction SilentlyContinue)) { throw 'The GitHub CLI (gh) is required to publish the release.' }

# Release notes default: commits since the last tag, or the last 20 commits when there is no tag yet.
$lastTag = (git describe --tags --abbrev=0 --match 'v*' 2>$null)
if ($LASTEXITCODE -eq 0 -and $lastTag) {
    $generated = (git log --format='- %s' "$($lastTag.Trim())..HEAD") -join "`n"
} else {
    $lastTag = $null
    $generated = (git log --format='- %s' -20) -join "`n"
}
if (-not $generated) { $generated = "Release $Version" }

# ---- 2. Version files (restored on dry run, test failure or build failure) ----
$files = @(
    @{ Path = Join-Path $repoRoot 'plugin\manifest.xml'; Pattern = '(<Version>)[^<]*(</Version>)'; Replace = "`${1}$Version`${2}" },
    @{ Path = $pluginPkg;                                  Pattern = '("version"\s*:\s*")[^"]*(")';  Replace = "`${1}$Version`${2}" },
    @{ Path = Join-Path $repoRoot 'package.json';          Pattern = '("version"\s*:\s*")[^"]*(")';  Replace = "`${1}$Version`${2}" }
)
foreach ($f in $files) { $f.Original = [System.IO.File]::ReadAllBytes($f.Path) }
$committed = $false

try {
    foreach ($f in $files) {
        $text = [System.IO.File]::ReadAllText($f.Path)
        $re = New-Object System.Text.RegularExpressions.Regex($f.Pattern)
        if (-not $re.IsMatch($text)) { throw "Could not find the version field in $($f.Path)" }
        $hasBom = $f.Original.Length -ge 3 -and $f.Original[0] -eq 0xEF -and $f.Original[1] -eq 0xBB -and $f.Original[2] -eq 0xBF
        [System.IO.File]::WriteAllText($f.Path, $re.Replace($text, $f.Replace, 1), (New-Object System.Text.UTF8Encoding($hasBom)))
    }

    # ---- 3. Tests ----
    npm test
    if ($LASTEXITCODE -ne 0) { throw 'npm test failed; release stopped.' }

    # ---- 4. Installer ----
    & (Join-Path $PSScriptRoot 'build-installer.ps1') -Version $Version
    if ($LASTEXITCODE -ne 0 -and $null -ne $LASTEXITCODE) { throw 'build-installer.ps1 failed.' }
    $exe = Join-Path $repoRoot "dist\EditingSuite-Setup-$Version.exe"
    $sha = "$exe.sha256"
    if (-not (Test-Path -LiteralPath $exe) -or -not (Test-Path -LiteralPath $sha)) { throw 'Installer or checksum is missing from dist\.' }

    # ---- 5. Notes (edited in notepad on a real run) ----
    $notesFile = Join-Path $repoRoot "dist\release-notes-$Version.md"
    $text = if ($Notes) { $Notes } else { $generated }
    [System.IO.File]::WriteAllText($notesFile, $text + "`n", $utf8)
    if (-not $DryRun -and -not $NoEdit) {
        Write-Host 'Edit the release notes in notepad, save, and close it to continue...'
        Start-Process -FilePath notepad.exe -ArgumentList "`"$notesFile`"" -Wait
    }
    $finalNotes = ([System.IO.File]::ReadAllText($notesFile, $utf8)).Trim()
    if (-not $finalNotes) { throw 'Release notes are empty; release stopped.' }

    # latest.json: UTF-8 without BOM, exact installer size, final notes
    $latest = [ordered]@{
        version     = $Version
        notes       = $finalNotes
        publishedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        size        = (Get-Item -LiteralPath $exe).Length
    }
    $latestFile = Join-Path $repoRoot 'dist\latest.json'
    $json = $latest | ConvertTo-Json
    [System.IO.File]::WriteAllText($latestFile, $json + "`n", $utf8)

    # ---- 6. Dry run stops here ----
    if ($DryRun) {
        Write-Host ''
        Write-Host "DRY RUN for $tag (nothing committed, tagged, pushed or published). A real run would:"
        Write-Host "  1. git commit 'release: $tag' (manifest.xml, plugin/package.json, package.json)"
        Write-Host "  2. git tag $tag"
        Write-Host '  3. git push origin main --follow-tags'
        Write-Host "  4. gh release create $tag with:"
        Write-Host "       $exe"
        Write-Host "       $sha"
        Write-Host "       $latestFile"
        Write-Host 'Previous tag: ' -NoNewline; Write-Host ($(if ($lastTag) { $lastTag.Trim() } else { '(none; notes use the last 20 commits)' }))
        Write-Host 'Notes:'; Write-Host $finalNotes
        Write-Host 'latest.json:'; Write-Host $json
        return
    }

    # ---- 7. Commit, tag, push ----
    Invoke-Git add -- plugin/manifest.xml plugin/package.json package.json
    $msg = Join-Path $repoRoot "dist\release-commit-$Version.txt"
    [System.IO.File]::WriteAllText($msg, "release: $tag`n`nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`n", $utf8)
    Invoke-Git commit -F $msg
    $committed = $true
    Invoke-Git tag $tag
    Invoke-Git push origin main --follow-tags

    # ---- 8. Publish (the update check reads latest.json from releases/latest/download/) ----
    & gh release create $tag $exe $sha $latestFile --title "Editing Suite $Version" --notes-file $notesFile
    if ($LASTEXITCODE -ne 0) { throw "gh release create failed (exit $LASTEXITCODE). The commit and tag are pushed; re-run just the gh step by hand." }
    Write-Host "Released $tag."
}
finally {
    if (-not $committed) {
        foreach ($f in $files) { [System.IO.File]::WriteAllBytes($f.Path, $f.Original) }
    }
}
