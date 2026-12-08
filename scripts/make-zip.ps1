# Build the release ZIP on Windows: dist\u1-bridge-v<version>.zip
# Bundles bridge-node with esbuild so users need zero `npm install`.
# (Same contents as scripts/make-release.sh; version from bridge-node\package.json.)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$version = (Get-Content "$repo\bridge-node\package.json" -Raw | ConvertFrom-Json).version
$name = "u1-bridge-v$version"
New-Item -ItemType Directory -Force -Path "$repo\dist" | Out-Null
$zipPath = "$repo\dist\$name.zip"
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }

& node "$repo\bridge-node\build.js"
if ($LASTEXITCODE -ne 0) { throw "bridge-node/build.js failed" }

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$topItems = @(
    "install.bat", "uninstall.bat",
    "install.sh", "uninstall.sh",
    "README.md", "LICENSE",
    "files"
)
# never shipped
$skipNames = @("node_modules", "dist", "test", ".git", "package-lock.json")

$zip = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    function Add-FileToZip([string]$absPath, [string]$entryName) {
        # Forward slashes: backslash entry names break unzip on Linux/macOS
        $entry = $zip.CreateEntry("$name/" + $entryName.Replace('\', '/'), [System.IO.Compression.CompressionLevel]::Optimal)
        $es = $entry.Open(); $fs = [System.IO.File]::OpenRead($absPath)
        try { $fs.CopyTo($es) } finally { $fs.Dispose(); $es.Dispose() }
    }
    foreach ($item in $topItems) {
        $abs = Join-Path $repo $item
        if (-not (Test-Path $abs)) { throw "missing: $item" }
        if (Test-Path $abs -PathType Leaf) {
            Add-FileToZip $abs $item
        } else {
            $files = Get-ChildItem $abs -Recurse -File | Where-Object {
                $rel = $_.FullName.Substring($abs.Length + 1)
                -not ($skipNames | Where-Object { $rel -eq $_ -or $rel -like "$_\*" -or $rel -like "*\$_\*" })
            }
            foreach ($f in $files) { Add-FileToZip $f.FullName ($item + "\" + $f.FullName.Substring($abs.Length + 1)) }
        }
    }
    # Stage the self-contained esbuild output as bridge-node/
    $distDir = Join-Path $repo "bridge-node\dist"
    Get-ChildItem $distDir -Recurse -File | ForEach-Object {
        Add-FileToZip $_.FullName ("bridge-node\" + $_.FullName.Substring($distDir.Length + 1))
    }
} finally {
    $zip.Dispose()
}

$size = (Get-Item $zipPath).Length
Write-Host "Zip created: $zipPath ($([math]::Round($size/1MB, 2)) MB)" -ForegroundColor Green
