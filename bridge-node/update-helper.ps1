# update-helper.ps1 - finishes a self-update started from the Device tab
# (About -> Update now) on Windows. See updater.js and traps.md #169, #172.
#
# The Bridge has already downloaded, checked and unpacked the release, then
# started this script elevated (UAC prompt), because the profiles and the
# Bridge live in the BambuStudio folder under Program Files. It runs hidden
# and never asks anything:
#   1. if BambuStudio is open: wait a few seconds (the Device tab says it's
#      about to close), then close it like its X button does, so it saves
#      BambuStudio.conf and can still ask to save an unsaved project. The
#      installer must not run while BambuStudio is open (it rewrites
#      BambuStudio.conf on exit)
#   2. run the new package's install.ps1 -Unattended, which keeps settings,
#      replaces profiles and the Bridge, and restarts the Bridge
#   3. write the result to the status file the Bridge reads (About shows it)
#   4. reopen BambuStudio if it was open, as the user (not elevated) - also
#      when the install failed, so nobody is left without it
# Output goes to update-install.log next to the status file.
# Must stay ASCII and run on Windows PowerShell 5.1.
param(
    [Parameter(Mandatory)][string]$PkgDir,
    [Parameter(Mandatory)][string]$StatusFile,
    [Parameter(Mandatory)][string]$Version,
    [string]$BambuDir = "",
    [int]$CloseDelaySeconds = 5,      # time for the Device tab to show "closing"
    [int]$CloseTimeoutSeconds = 300,  # e.g. answering "save project?"
    [string[]]$ProcessNames = @("bambu-studio", "bambustudio")
)

$ErrorActionPreference = "Continue"
$updateDir = Split-Path -Parent $StatusFile
$installLog = Join-Path $updateDir "update-install.log"

# Hide this window and load Win32 window-closing helpers. Newer Bridges start
# this script hidden already; 1.1.0 started it visible, so it hides itself too.
# CloseProcessWindows posts WM_CLOSE to titled visible top-level windows so
# Windows 11 overlay windows (e.g. UAC_InputIndicatorOverlayWnd) don't swallow
# Process.CloseMainWindow().
try {
    Add-Type -Namespace U1Bridge -Name Win32 -MemberDefinition @'
public delegate bool EnumWindowsProc(System.IntPtr hWnd, System.IntPtr lParam);
[DllImport("kernel32.dll")] public static extern System.IntPtr GetConsoleWindow();
[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, System.IntPtr lParam);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr hWnd, out uint lpdwProcessId);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr hWnd);
[DllImport("user32.dll")] public static extern System.IntPtr GetWindow(System.IntPtr hWnd, uint uCmd);
[DllImport("user32.dll")] public static extern int GetWindowTextLength(System.IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr hWnd, uint Msg, System.IntPtr wParam, System.IntPtr lParam);
public static int CloseProcessWindows(uint targetPid) {
    int sent = 0;
    EnumWindows((hwnd, lParam) => {
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        if (pid == targetPid && IsWindowVisible(hwnd) && GetWindow(hwnd, 4) == System.IntPtr.Zero && GetWindowTextLength(hwnd) > 0) {
            PostMessage(hwnd, 0x0010, System.IntPtr.Zero, System.IntPtr.Zero);
            sent++;
        }
        return true;
    }, System.IntPtr.Zero);
    return sent;
}
'@
    $hwnd = [U1Bridge.Win32]::GetConsoleWindow()
    if ($hwnd -ne [System.IntPtr]::Zero) { [U1Bridge.Win32]::ShowWindow($hwnd, 0) | Out-Null }
} catch { }

function Write-Log([string]$Text) {
    try { Add-Content -Path $installLog -Value ("{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Text) } catch { }
}

function Write-Status([string]$State, [string]$Message = "", [string]$ErrorText = "") {
    $obj = [ordered]@{
        state   = $State
        version = $Version
        message = $Message
        error   = $ErrorText
        at      = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    }
    $json = $obj | ConvertTo-Json -Compress
    try {
        $tmp = "$StatusFile.tmp"
        [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding($false)))
        Move-Item -Path $tmp -Destination $StatusFile -Force
    } catch { }
    Write-Log "status: $State $Message$ErrorText"
}

$script:bambuExe = ""   # set when we closed BambuStudio, so we reopen it

function Open-BambuStudio {
    if ($script:bambuExe -and (Test-Path $script:bambuExe)) {
        # Through Explorer so BambuStudio runs as the user, not elevated like this script
        Write-Log "Reopening $($script:bambuExe)"
        Start-Process "explorer.exe" -ArgumentList "`"$($script:bambuExe)`""
    }
}

function Stop-WithError([string]$Text) {
    Write-Status "failed" "" $Text
    Open-BambuStudio
    exit 1
}

try { Remove-Item -Path $installLog -Force -ErrorAction SilentlyContinue } catch { }
Write-Log "=== Update to v$Version (package $PkgDir) ==="

$installScript = Join-Path $PkgDir "files\scripts\install.ps1"
if (-not (Test-Path $installScript)) { $installScript = Join-Path $PkgDir "install.ps1" }
if (-not (Test-Path $installScript)) {
    Stop-WithError "The downloaded package is incomplete (install.ps1 missing): $PkgDir"
}

# Settings, the launcher and the startup shortcut are per-user. If the UAC
# prompt was approved with a different (admin) account, the installer would
# write them into that account's profile instead, so stop here.
if ($env:APPDATA -and -not $StatusFile.StartsWith($env:APPDATA, [System.StringComparison]::OrdinalIgnoreCase)) {
    Stop-WithError "The update was approved with a different Windows account. Run it again and approve it with your own account (or run install.bat from the ZIP)."
}

# 1. Close BambuStudio
$running = @(Get-Process -Name $ProcessNames -ErrorAction SilentlyContinue)
if ($running.Count -gt 0) {
    try { $script:bambuExe = $running[0].Path } catch { }
    if (-not $script:bambuExe -and $BambuDir) { $script:bambuExe = Join-Path $BambuDir "bambu-studio.exe" }
    Write-Status "waiting" "BambuStudio closes in a few seconds to install v$Version, then reopens"
    Start-Sleep -Seconds $CloseDelaySeconds
    Write-Log "Closing BambuStudio"
    $closedAnyWindow = $false
    foreach ($p in $running) {
        $sent = 0
        try { $sent = [U1Bridge.Win32]::CloseProcessWindows([uint32]$p.Id) } catch { }
        if ($sent -gt 0) {
            $closedAnyWindow = $true
        } else {
            try { if ($p.CloseMainWindow()) { $closedAnyWindow = $true } } catch { }
        }
    }
    if (-not $closedAnyWindow) {
        # Every matched process has no visible window (e.g. minimized to the
        # system tray or lingering in the background). Give it a brief moment
        # in case it was already exiting, then fail fast with a clear hint
        # instead of sitting silently for CloseTimeoutSeconds.
        Start-Sleep -Seconds 2
        if (Get-Process -Name $ProcessNames -ErrorAction SilentlyContinue) {
            $script:bambuExe = ""
            Stop-WithError "BambuStudio is running in the background or system tray with no open window. Quit it from the system tray icon, then try Update now again."
        }
    }
    $deadline = (Get-Date).AddSeconds($CloseTimeoutSeconds)
    while (Get-Process -Name $ProcessNames -ErrorAction SilentlyContinue) {
        if ((Get-Date) -gt $deadline) {
            # Still open (e.g. "save project?" was cancelled): change nothing.
            $script:bambuExe = ""
            Stop-WithError "BambuStudio didn't close, so the update wasn't installed. Nothing was changed; try Update now again."
        }
        Start-Sleep -Seconds 2
    }
    Write-Log "BambuStudio closed"
    Start-Sleep -Seconds 3   # let it finish writing BambuStudio.conf
}

# 2. Run the new installer, keeping the current auto-start choice
$startup = [System.Environment]::GetFolderPath('Startup')
$autoStart = "no"
if (Test-Path (Join-Path $startup "BambuStudio Bridge.lnk")) { $autoStart = "yes" }

Write-Status "installing" "Installing v$Version"
$installArgs = @{ Unattended = $true; AllowNodeDownload = $true; AutoStart = $autoStart }
if ($BambuDir) { $installArgs.BambuDir = $BambuDir }
$code = 1
try {
    & $installScript @installArgs *>> $installLog
    $code = $LASTEXITCODE
} catch {
    Write-Log "Installer error: $_"
    $code = 1
}

# 3. Report, 4. reopen
if ($code -eq 0) {
    Write-Status "done" "Updated to v$Version"
} elseif ($code -eq 2) {
    Write-Status "done" "Updated to v$Version with warnings (see update-install.log)"
} else {
    Write-Status "failed" "" "The installer stopped with code $code. Details in $installLog"
}
Open-BambuStudio
if ($code -eq 0 -or $code -eq 2) { exit 0 }
exit 1
