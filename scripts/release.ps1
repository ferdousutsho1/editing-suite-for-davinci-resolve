#Requires -Version 7
# One-command release: bumps the three version files, runs the tests, builds the installer, commits,
# tags, pushes and publishes a GitHub release (installer, checksum and latest.json).
# Usage: pwsh -File scripts/release.ps1 -Version x.y.z [-Notes <text>] [-NoEdit] [-DryRun]
#   -DryRun  does everything up to and including the build and latest.json (written to dist\), then restores
#            the version files; it commits, tags, pushes and publishes nothing, and never opens notepad.
#   -NoEdit  skips the notepad step in a real run and uses the notes as generated (or as given by -Notes).
#   -Yes     skips the final 'type release to publish' confirmation (for unattended runs).
param(
    [Parameter(Mandatory = $true)][string]$Version,
    [string]$Notes,
    [switch]$NoEdit,
    [switch]$Yes,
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
if ($hasRemote) {
    git fetch origin 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'git fetch origin failed; cannot verify main is up to date.' }
    $null = git rev-parse --verify -q refs/remotes/origin/main
    if ($LASTEXITCODE -eq 0) {
        $behind = [int](git rev-list --count HEAD..origin/main)
        if ($behind -gt 0) { throw "Local main is $behind commit(s) behind (or diverged from) origin/main. Pull or rebase first." }
    }
    $remoteTag = git ls-remote --tags origin "refs/tags/$tag"
    if ($LASTEXITCODE -ne 0) { throw 'git ls-remote failed; cannot verify the tag is free on origin.' }
    if ($remoteTag) { throw "Tag $tag already exists on origin." }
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
        publishedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ', [cultureinfo]::InvariantCulture)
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
        Write-Host "  2. git tag -a $tag"
        Write-Host "  3. git push origin main $tag"
        Write-Host "  4. (after you type 'release' to confirm) gh release create $tag --verify-tag with:"
        Write-Host "       $exe"
        Write-Host "       $sha"
        Write-Host "       $latestFile"
        Write-Host 'Previous tag: ' -NoNewline; Write-Host ($(if ($lastTag) { $lastTag.Trim() } else { '(none; notes use the last 20 commits)' }))
        Write-Host 'Notes:'; Write-Host $finalNotes
        Write-Host 'latest.json:'; Write-Host $json
        return
    }

    # ---- 7. Final confirmation: the last abort point before anything irreversible ----
    if (-not $Yes) {
        Write-Host ''
        Write-Host "Final release notes for ${tag}:"
        Write-Host $finalNotes
        Write-Host ''
        $answer = Read-Host "Type 'release' to publish $tag (anything else aborts)"
        if ($answer -ne 'release') { throw 'Aborted by user; nothing was committed.' }
    }

    # ---- 8. Commit and tag (local only; on failure the index and files are put back) ----
    $versionFiles = @('plugin/manifest.xml', 'plugin/package.json', 'package.json')
    try {
        Invoke-Git add -- @versionFiles
        $msg = Join-Path $repoRoot "dist\release-commit-$Version.txt"
        [System.IO.File]::WriteAllText($msg, "release: $tag`n", $utf8)
        Invoke-Git commit -F $msg
        $committed = $true
    } catch {
        $err = $_
        if (-not $committed) { & git reset -q -- @versionFiles 2>$null }
        throw $err
    }
    $files3 = @($exe, $sha, $latestFile)
    $quotedFiles = ($files3 | ForEach-Object { '"' + $_ + '"' }) -join ' '
    $createCmd = "gh release create $tag --verify-tag --title `"Editing Suite $Version`" --notes-file `"$notesFile`" $quotedFiles"
    $recover = "The release commit exists locally on main ($(git rev-parse --short HEAD)). "
    try { Invoke-Git tag -a $tag -m "release: $tag" }
    catch { throw "$recover Tagging failed: $($_.Exception.Message)`nFix it, then run: git tag -a $tag -m `"release: $tag`"; git push origin main $tag; $createCmd" }

    # ---- 9. Push main and the tag explicitly ----
    try { Invoke-Git push origin main $tag }
    catch { throw "$recover Tag $tag exists locally; nothing was published. Push failed: $($_.Exception.Message)`nFix it, then run: git push origin main $tag; $createCmd" }

    # ---- 10. Publish (the update check reads latest.json from releases/latest/download/) and verify ----
    $ghFix = "main and $tag are pushed. If the release exists, run: gh release upload $tag $quotedFiles --clobber`nIf it does not exist, run: $createCmd`nTo start over: gh release delete $tag --yes"
    & gh release create $tag @files3 --verify-tag --title "Editing Suite $Version" --notes-file $notesFile
    if ($LASTEXITCODE -ne 0) { throw "gh release create failed (exit $LASTEXITCODE). $ghFix" }
    $assets = (& gh release view $tag --json assets | ConvertFrom-Json).assets.name
    $missing = @($files3 | ForEach-Object { Split-Path -Leaf $_ } | Where-Object { $assets -notcontains $_ })
    if ($missing.Count -gt 0) { throw "Release $tag is missing asset(s): $($missing -join ', '). $ghFix" }
    Write-Host "Released $tag."
}
finally {
    if (-not $committed) {
        foreach ($f in $files) { [System.IO.File]::WriteAllBytes($f.Path, $f.Original) }
    }
}
