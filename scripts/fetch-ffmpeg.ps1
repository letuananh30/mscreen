# Downloads the FFmpeg build mscreen bundles as a Tauri sidecar and checks it against the release checksum.
# LGPL build on purpose: it has no GPL encoders (x264/x265), so shipping it does not put the app under the GPL.
# BtbN prunes old autobuilds; when this release is gone, pick a newer "win64-lgpl-<version>.zip" from
# https://github.com/BtbN/FFmpeg-Builds/releases and update the two values below.
param(
    [string]$Release = "autobuild-2026-12-08-12-40",
    [string]$Asset = "ffmpeg-n9.1-15-gf808c539ae-win64-lgpl-9.1.zip"
)
$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$target = Join-Path $root "src-tauri\binaries\ffmpeg-x86_64-pc-windows-msvc.exe"
$base = "https://github.com/BtbN/FFmpeg-Builds/releases/download/$Release"

$work = Join-Path ([IO.Path]::GetTempPath()) ("mscreen-ffmpeg-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $work | Out-Null
try {
    $zip = Join-Path $work $Asset
    $sums = Join-Path $work "checksums.sha256"
    Write-Host "Downloading $Asset ..."
    Invoke-WebRequest -Uri "$base/$Asset" -OutFile $zip -UseBasicParsing
    Invoke-WebRequest -Uri "$base/checksums.sha256" -OutFile $sums -UseBasicParsing

    $line = Get-Content $sums | Where-Object { $_ -match ("\s\*?" + [Regex]::Escape($Asset) + "$") } | Select-Object -First 1
    if (-not $line) { throw "checksums.sha256 has no entry for $Asset" }
    $expected = ($line -split "\s+")[0].ToLowerInvariant()
    $actual = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
    if ($expected -ne $actual) { throw "SHA-256 mismatch for ${Asset}: expected $expected, got $actual" }
    Write-Host "Checksum OK ($actual)"

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($zip)
    try {
        $entry = $archive.Entries | Where-Object { $_.FullName -like "*/bin/ffmpeg.exe" } | Select-Object -First 1
        if (-not $entry) { throw "bin/ffmpeg.exe not found in $Asset" }
        New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)
    } finally {
        $archive.Dispose()
    }
    Write-Host "Saved $target"
} finally {
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
