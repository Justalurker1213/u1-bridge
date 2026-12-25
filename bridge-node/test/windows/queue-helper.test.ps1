# Windows CI test for queue-helper.ps1 (run by .github/workflows/ci.yml).
# A stand-in app plays BambuStudio: Ctrl+J shows a window with the queue's
# title, and closing that window hides it. Not covered: real BambuStudio.
# Must stay ASCII and run on Windows PowerShell 5.1.
$ErrorActionPreference = "Stop"
$helper = Join-Path $PSScriptRoot "..\..\queue-helper.ps1"
$fakeName = "u1-bridge-fake-queue"
$failed = $false
function Fail([string]$Text) { Write-Host "::error::$Text"; $script:failed = $true }

$root = Join-Path $env:TEMP "u1-queue-ci"
Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $root | Out-Null
$fake = Join-Path $root "$fakeName.exe"
Add-Type -OutputType WindowsApplication -OutputAssembly $fake -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System;
using System.IO;
using System.Windows.Forms;
public static class StandIn {
    [STAThread]
    public static void Main(string[] args) {
        string log = args[0];
        bool preload = args.Length > 1 && args[1] == "preload";
        bool dialog = args.Length > 1 && args[1] == "dialog";
        var f = new Form { Text = "Untitled - BambuStudio", Width = 600, Height = 400, KeyPreview = true };
        Form queue = null;
        // A posted WM_CLOSE (what the helper sends) isn't CloseReason.UserClosing
        Action make = () => {
            queue = new Form { Text = "Print host upload queue", Owner = f };
            queue.FormClosing += (s, e) => { if (e.CloseReason != CloseReason.FormOwnerClosing) { e.Cancel = true; queue.Hide(); File.AppendAllText(log, "hidden\n"); } };
            var h = queue.Handle;
        };
        f.KeyDown += (s, e) => {
            if (e.Control && e.KeyCode == Keys.J) { if (queue == null) make(); queue.Show(); File.AppendAllText(log, "shown\n"); }
        };
        f.Shown += (s, e) => {
            if (preload) make();
            f.TopMost = true; f.Activate();
            if (dialog) new Form { Text = "Some dialog" }.ShowDialog(f);
        };
        Application.Run(f);
    }
}
'@
Add-Type -Namespace U1Test -Name Win32 -MemberDefinition @'
[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr hWnd, out uint pid);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr hWnd);
'@

# Runs the stand-in and the helper together; returns what each of them wrote
function Invoke-Case([string]$Name, [string]$Mode, [int]$Seconds) {
    $log = Join-Path $root "$Name.log"; $out = Join-Path $root "$Name.out"; $err = Join-Path $root "$Name.err"
    Set-Content -Path $log -Value "" -NoNewline
    $app = Start-Process $fake -PassThru -ArgumentList "`"$log`"", $Mode
    Start-Sleep -Seconds 2
    [uint32]$front = 0
    [U1Test.Win32]::GetWindowThreadProcessId([U1Test.Win32]::GetForegroundWindow(), [ref]$front) | Out-Null
    $h = Start-Process powershell.exe -PassThru -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err -ArgumentList @(
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "`"$helper`"",
        "-ParentId", "$PID", "-ProcessNames", $fakeName, "-PollMs", "300", "-SettleMs", "1000")
    Start-Sleep -Seconds $Seconds
    $result = @{
        InFront = ($front -eq $app.Id)
        HelperAlive = (-not $h.HasExited)
        App = [string](Get-Content $log -Raw)
        Out = [string](Get-Content $out -Raw)
        Err = [string](Get-Content $err -Raw)
    }
    Stop-Process -Id $h.Id, $app.Id -Force -ErrorAction SilentlyContinue
    Write-Host "[$Name] in front: $($result.InFront); app: $($result.App -replace "`n", ' '); helper: $($result.Out -replace "\r?\n", ' | ') $($result.Err)"
    if (-not $result.HelperAlive) { Fail "${Name}: the helper stopped early: $($result.Err)" }
    if ($result.Out -notmatch "ready") { Fail "${Name}: the helper didn't start: $($result.Err)" }
    return $result
}
function Count([string]$Text, [string]$Word) { return ([regex]::Matches($Text, $Word)).Count }

# 1. Opens the queue window once and closes it again
$r = Invoke-Case "opens-once" "plain" 14
if (-not $r.InFront) {
    Write-Host "::warning::1. skipped: the stand-in app couldn't get focus on this runner"
} else {
    if ((Count $r.App "shown") -ne 1) { Fail "expected one Ctrl+J, got: $($r.App)" }
    if ((Count $r.App "hidden") -ne 1) { Fail "the queue window wasn't closed: $($r.App)" }
    if ($r.Out -notmatch "opened and closed") { Fail "helper output: $($r.Out)" }
}

# 2. The window already exists (hidden), as in versions without the bug: no keys
$r = Invoke-Case "already-exists" "preload" 9
if ((Count $r.App "shown") -ne 0) { Fail "pressed Ctrl+J although the window existed" }
if ($r.Out -notmatch "already exists") { Fail "didn't notice the existing window: $($r.Out)" }

# 3. A dialog is open in the app: no keys
$r = Invoke-Case "dialog-open" "dialog" 9
if ((Count $r.App "shown") -ne 0 -or $r.Out -match "opened|gave up|accept") { Fail "acted while a dialog was open: $($r.Out)" }

# 4. Exits by itself when the Bridge is gone
$parent = Start-Process powershell.exe -PassThru -WindowStyle Hidden -ArgumentList "-NoProfile", "-Command", "Start-Sleep 60"
$h = Start-Process powershell.exe -PassThru -WindowStyle Hidden -ArgumentList @(
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "`"$helper`"", "-ParentId", "$($parent.Id)", "-ProcessNames", $fakeName, "-PollMs", "300")
Start-Sleep -Seconds 5
if ($h.HasExited) { Fail "helper stopped while its parent was running" }
Stop-Process -Id $parent.Id -Force
if (-not $h.WaitForExit(8000)) { Fail "helper kept running after its parent ended"; Stop-Process -Id $h.Id -Force }

Remove-Item $root -Recurse -Force -ErrorAction SilentlyContinue
if ($failed) { exit 1 }
Write-Host "queue-helper.ps1: OK"
