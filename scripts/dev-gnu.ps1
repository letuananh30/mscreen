# Runs the Tauri CLI with the Rust GNU toolchain, for machines without the MSVC build tools.
#   .\scripts\dev-gnu.ps1            -> tauri dev
#   .\scripts\dev-gnu.ps1 build      -> tauri build
#   .\scripts\dev-gnu.ps1 cargo test -> cargo test in src-tauri
#
# Linking follows the GNU setup that needs nothing from Visual Studio:
# - rustup's own MinGW gcc is the linker driver (it cannot compile C, only link);
# - rust-lld, hard-linked as "ld", does the linking, because llvm-dlltool import
#   libraries crash at runtime when linked by GNU ld;
# - llvm-ar, hard-linked under a name containing "dlltool", builds import libraries.
# Tauri also compiles a Windows resource (icon, version info, manifest), which needs
# windres; that comes from llvm-mingw:
#   winget install --id MartinStorsjo.LLVM-MinGW.MSVCRT
param([Parameter(ValueFromRemainingArguments = $true)] [string[]] $TauriArgs)

$ErrorActionPreference = 'Stop'
if (-not $TauriArgs) { $TauriArgs = @('dev') }

$toolchain = 'stable-x86_64-pc-windows-gnu'
$triple = 'x86_64-pc-windows-gnu'
$rustBin = "$env:USERPROFILE\.rustup\toolchains\$toolchain\lib\rustlib\$triple\bin"
if (-not (Test-Path $rustBin)) {
    rustup toolchain install $toolchain --profile minimal --component llvm-tools
}
if (-not (Test-Path "$rustBin\llvm-ar.exe")) {
    rustup component add llvm-tools --toolchain $toolchain
}

# Hard links must stay on the volume that holds the rustup toolchain.
$tools = "$env:USERPROFILE\.cargo\gnu-tools"
New-Item -ItemType Directory -Force $tools | Out-Null
if (-not (Test-Path "$tools\llvm-dlltool.exe")) {
    New-Item -ItemType HardLink -Path "$tools\llvm-dlltool.exe" -Target "$rustBin\llvm-ar.exe" | Out-Null
}
if (-not (Test-Path "$tools\ld.exe")) {
    New-Item -ItemType HardLink -Path "$tools\ld.exe" -Target "$rustBin\rust-lld.exe" | Out-Null
}

$mingw = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\MartinStorsjo.LLVM-MinGW.*\llvm-mingw-*\bin" -Directory -ErrorAction SilentlyContinue |
    Sort-Object FullName -Descending | Select-Object -First 1
if (-not $mingw) {
    throw 'windres not found. Install llvm-mingw: winget install --id MartinStorsjo.LLVM-MinGW.MSVCRT'
}

# Tauri bundles binaries/ffmpeg-<target triple>.exe; the tracked file is named for MSVC.
$binaries = Join-Path $PSScriptRoot '..\src-tauri\binaries'
$ffmpegGnu = Join-Path $binaries "ffmpeg-$triple.exe"
if (-not (Test-Path $ffmpegGnu)) {
    New-Item -ItemType HardLink -Path $ffmpegGnu -Target (Join-Path $binaries 'ffmpeg-x86_64-pc-windows-msvc.exe') | Out-Null
}

$toolsFwd = $tools -replace '\\', '/'
$env:RUSTUP_TOOLCHAIN = $toolchain
# An explicit linker keeps llvm-mingw's gcc (clang) out of the link even if it is on PATH.
$env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = "$rustBin\self-contained\x86_64-w64-mingw32-gcc.exe"
$env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_RUSTFLAGS = "-C dlltool=$toolsFwd/llvm-dlltool.exe -C link-arg=-B$toolsFwd/"
# Appended, so only tools nothing else provides (windres) are picked up from llvm-mingw.
$env:PATH = "$env:PATH;$($mingw.FullName)"

Push-Location (Join-Path $PSScriptRoot '..')
try {
    if ($TauriArgs[0] -eq 'cargo') {
        Set-Location src-tauri
        cargo @($TauriArgs | Select-Object -Skip 1)
    } else {
        npm run tauri -- @TauriArgs
    }
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
