# Windows CI test for update-helper.ps1 (run by .github/workflows/ci.yml).
# Runs the helper with -NonInteractive, so any prompt it still had would make
# it fail instead of waiting. A stub install.ps1 stands in for the real one.
# Not covered: the UAC prompt (CI runs it directly) and real BambuStudio.
# Must stay ASCII and run on Windows PowerShell 5.1.
$ErrorActionPreference = "Stop"
$helper = Join-Path $PSScriptRoot "..\..\update-helper.ps1"
$fakeName = "u1-bridge-fake-bambu"
$failed = $false
function Fail([string]$Text) { Write-Host "::error::$Text"; $script:failed = $true }

# Verify default -ProcessNames includes real bambu-studio.exe (regression guard)
$helperSrc = Get-Content $helper -Raw
if ($helperSrc -notmatch '"bambu-studio"') { Fail "update-helper.ps1 does not target bambu-studio" }

Get-Process -Name $fakeName -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
$root = Join-Path $env:APPDATA "u1-bridge-ci"
Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue
$pkg = Join-Path $root "pkg"
$pkgScripts = Join-Path $pkg "files\scripts"
$statusFile = Join-Path $root "update\status.json"
New-Item -ItemType Directory -Force -Path $pkgScripts, (Split-Path $statusFile) | Out-Null
$argsFile = Join-Path $root "install-args.txt"
# Stub installer at the new layout path: records how it was called
Set-Content -Path (Join-Path $pkgScripts "install.ps1") -Encoding ASCII -Value @"
param([switch]`$Unattended, [switch]`$AllowNodeDownload, [string]`$AutoStart = "ask", [string]`$BambuDir = "")
Write-Host "stub installer"
Set-Content -Path "$argsFile" -Value ("Unattended=" + `$Unattended + " AllowNodeDownload=" + `$AllowNodeDownload + " AutoStart=" + `$AutoStart)
exit 0
"@

function Invoke-Helper {
    $p = Start-Process powershell.exe -PassThru -Wait -NoNewWindow -ArgumentList @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "`"$helper`"",
        "-PkgDir", "`"$pkg`"", "-StatusFile", "`"$statusFile`"", "-Version", "9.9.9",
        "-CloseDelaySeconds", "1", "-CloseTimeoutSeconds", "30",
        "-ProcessNames", $fakeName)
    return $p.ExitCode
}

# 1. BambuStudio not running: installs, reports done, opens nothing
$code = Invoke-Helper
$status = Get-Content $statusFile -Raw | ConvertFrom-Json
if ($code -ne 0) { Fail "helper exit code $code" }
if ($status.state -ne "done" -or $status.version -ne "9.9.9") { Fail "status: $($status | ConvertTo-Json -Compress)" }
$installArgs = Get-Content $argsFile -Raw
if ($installArgs -notmatch "Unattended=True AllowNodeDownload=True AutoStart=(yes|no)") { Fail "installer called with: $installArgs" }
if (-not (Test-Path (Join-Path $root "update\update-install.log"))) { Fail "no update-install.log" }
Write-Host "1. without BambuStudio: exit $code, status $($status.state), installer: $installArgs"

# 2. A stand-in window is closed before installing and reopened after
# Uses a dedicated process name so running this test locally never touches a real BambuStudio
$fakeDir = Join-Path $root "fake"
New-Item -ItemType Directory -Force -Path $fakeDir | Out-Null
# A tiny native WinForms exe (no console window) that closes on WM_CLOSE and
# can be reopened cleanly by Explorer without arguments, like bambu-studio.exe
$fake = Join-Path $fakeDir "$fakeName.exe"
Add-Type -OutputType WindowsApplication -OutputAssembly $fake -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.Windows.Forms;
public static class StandInBambu {
    [STAThread]
    public static void Main() {
        var f = new Form { Text = "Stand-in BambuStudio", Width = 240, Height = 120 };
        Application.Run(f);
    }
}
'@
Start-Process $fake | Out-Null
$deadline = (Get-Date).AddSeconds(15)
$hasWindow = $false
while ((Get-Date) -lt $deadline) {
    $p = Get-Process -Name $fakeName -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }
    if ($p) { $hasWindow = $true; break }
    Start-Sleep -Milliseconds 300
}
if (-not $hasWindow) {
    Write-Host "::notice::2. skipped: the stand-in BambuStudio got no window on this runner"
} else {
    $firstPid = ($p | Select-Object -First 1).Id
    $code = Invoke-Helper
    $status = Get-Content $statusFile -Raw | ConvertFrom-Json
    if ($code -ne 0 -or $status.state -ne "done") { Fail "with BambuStudio open: exit $code, status $($status | ConvertTo-Json -Compress)" }
    if (Get-Process -Id $firstPid -ErrorAction SilentlyContinue) { Fail "the original BambuStudio was not closed" }
    $log = Get-Content (Join-Path $root "update\update-install.log") -Raw
    if ($log -notmatch "BambuStudio closed") { Fail "log doesn't show BambuStudio closing" }
    if ($log -notmatch "Reopening") { Fail "log doesn't show BambuStudio reopening" }
    Start-Sleep -Seconds 3
    $again = Get-Process -Name $fakeName -ErrorAction SilentlyContinue
    if ($again) { Write-Host "2. with BambuStudio open: closed, installed, reopened (pid $($again[0].Id))" }
    else { Write-Host "::notice::2. reopen was requested (see log) but no new process seen; Explorer may not run on this runner" }
    Get-Process -Name $fakeName -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
}

# 3. A windowless background/tray process fails fast with an actionable hint
$bgDir = Join-Path $root "fake-bg"
New-Item -ItemType Directory -Force -Path $bgDir | Out-Null
$bgFake = Join-Path $bgDir "$fakeName.exe"
Copy-Item (Join-Path $PSHOME "powershell.exe") $bgFake -Force
$bgProc = Start-Process $bgFake -WindowStyle Hidden -PassThru -ArgumentList @("-NoProfile", "-Command", "Start-Sleep -Seconds 60")
Start-Sleep -Seconds 1
$t0 = Get-Date
$code = Invoke-Helper
$elapsed = ((Get-Date) - $t0).TotalSeconds
$status = Get-Content $statusFile -Raw | ConvertFrom-Json
try { Stop-Process -Id $bgProc.Id -Force -ErrorAction SilentlyContinue } catch { }
Get-Process -Name $fakeName -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
if ($code -ne 1 -or $status.state -ne "failed") { Fail "background process: expected fail, got exit $code status $($status | ConvertTo-Json -Compress)" }
if ($status.error -notmatch "background or system tray") { Fail "background process: expected tray hint, got: $($status.error)" }
if ($elapsed -ge 20) { Fail "background process: took $([math]::Round($elapsed, 1))s instead of failing fast" }
Write-Host "3. background/tray BambuStudio: failed fast in $([math]::Round($elapsed, 1))s with clear tray hint"

Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue
if ($failed) { exit 1 }
Write-Host "update-helper.ps1: OK"
