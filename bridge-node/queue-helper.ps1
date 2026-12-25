# queue-helper.ps1 - opens BambuStudio's upload queue window once per launch.
#
# BambuStudio 02.09.02.x creates its "Print host upload queue" window on the
# slicing thread during the first upload, which freezes or crashes it (traps.md
# #174, bambulab/BambuStudio#13389). Opening the window with Ctrl+J first
# creates it on the right thread. This script does that, then closes the window
# (BambuStudio only hides it, so it stays usable for the rest of the session).
#
# Started hidden by lib/queue_helper.js, and exits when that Bridge does. It
# only acts when the window doesn't exist yet, so versions without the bug are
# left alone. Keys go to whatever window has focus, so it presses Ctrl+J only
# when BambuStudio's main window has been in front for a moment, no dialog is
# open in it, and nobody is typing, clicking or holding a modifier key.
# Must stay ASCII and run on Windows PowerShell 5.1.
param(
    [Parameter(Mandatory)][int]$ParentId,
    [string[]]$ProcessNames = @("bambu-studio", "bambustudio"),
    [string]$MainTitle = "BambuStudio$",
    [string]$QueueTitle = "Print host upload queue",
    [int]$PollMs = 1000,
    [int]$SettleMs = 2000,
    [int]$IdleMs = 700,
    [int]$MaxAttempts = 4
)

$ErrorActionPreference = "Stop"

# C# 5 only: this is compiled by Windows PowerShell 5.1
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class U1Queue {
    delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
    // The mouse member gives the union its real size, which SendInput checks
    [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder s, int max);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);

    static string Title(IntPtr h) {
        // Doesn't message the other process, so a frozen BambuStudio can't block it
        var s = new StringBuilder(512);
        GetWindowText(h, s, s.Capacity);
        return s.ToString();
    }

    static uint Pid(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }

    // Hidden windows count: BambuStudio hides the queue window when it's closed
    public static IntPtr FindWindowOf(int pid, string title) {
        IntPtr found = IntPtr.Zero;
        EnumWindows((h, l) => {
            if (Pid(h) == (uint)pid && Title(h) == title) { found = h; return false; }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static bool IsVisible(IntPtr h) { return IsWindowVisible(h); }
    public static void Close(IntPtr h) { PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero); }

    // The process's main window if it's in front and no dialog blocks it
    public static IntPtr FrontMainWindow(int pid, string titleRegex) {
        IntPtr h = GetForegroundWindow();
        if (h == IntPtr.Zero || Pid(h) != (uint)pid) return IntPtr.Zero;
        if (!IsWindowVisible(h) || !IsWindowEnabled(h) || IsIconic(h)) return IntPtr.Zero;
        return System.Text.RegularExpressions.Regex.IsMatch(Title(h), titleRegex) ? h : IntPtr.Zero;
    }

    public static bool UserIsIdle(int ms) {
        var info = new LASTINPUTINFO();
        info.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
        if (!GetLastInputInfo(ref info)) return false;
        if (unchecked((uint)Environment.TickCount - info.dwTime) < (uint)ms) return false;
        // Mouse buttons, Shift, Ctrl, Alt, Windows keys
        foreach (int vk in new[] { 0x01, 0x02, 0x04, 0x10, 0x11, 0x12, 0x5B, 0x5C })
            if ((GetAsyncKeyState(vk) & 0x8000) != 0) return false;
        return true;
    }

    static INPUT Key(ushort vk, bool up) {
        var i = new INPUT();
        i.type = 1;
        i.u.ki.vk = vk;
        i.u.ki.flags = up ? 2u : 0u;
        return i;
    }

    // Ctrl+J as one batch, only if the expected window is still in front
    public static bool PressCtrlJ(IntPtr expected) {
        if (GetForegroundWindow() != expected) return false;
        var keys = new[] { Key(0x11, false), Key(0x4A, false), Key(0x4A, true), Key(0x11, true) };
        return SendInput((uint)keys.Length, keys, Marshal.SizeOf(typeof(INPUT))) == (uint)keys.Length;
    }
}
'@

function Say([string]$Text) { [Console]::Out.WriteLine($Text); [Console]::Out.Flush() }

# Waits for the queue window to open and closes it again.
# Returns "closed", "open" (it opened but stayed) or "missing".
function Close-QueueWindow([int]$Id) {
    $found = $false
    $lastClose = [DateTime]::MinValue
    $deadline = (Get-Date).AddSeconds(4)
    while ((Get-Date) -lt $deadline) {
        $queue = [U1Queue]::FindWindowOf($Id, $QueueTitle)
        if ($queue -ne [IntPtr]::Zero -and [U1Queue]::IsVisible($queue)) {
            $found = $true
            if (((Get-Date) - $lastClose).TotalMilliseconds -ge 1000) {
                [U1Queue]::Close($queue)
                $lastClose = Get-Date
            }
        } elseif ($found) {
            return "closed"
        }
        Start-Sleep -Milliseconds 30
    }
    if ($found) { return "open" }
    return "missing"
}

$done = @{}       # process id -> finished with it
$attempts = @{}   # process id -> Ctrl+J presses so far
$frontSince = @{} # process id -> when its main window came to the front
$notBefore = @{}  # process id -> earliest next attempt

Say "ready"
while (Get-Process -Id $ParentId -ErrorAction SilentlyContinue) {
    $running = @(Get-Process -Name $ProcessNames -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    foreach ($id in @($done.Keys)) { if ($running -notcontains $id) { $done.Remove($id) } }
    foreach ($id in @($attempts.Keys)) { if ($running -notcontains $id) { $attempts.Remove($id); $notBefore.Remove($id) } }
    foreach ($id in @($frontSince.Keys)) { if ($running -notcontains $id) { $frontSince.Remove($id) } }

    foreach ($id in $running) {
        if ($done[$id]) { continue }
        if ([U1Queue]::FindWindowOf($id, $QueueTitle) -ne [IntPtr]::Zero) {
            $done[$id] = $true
            Say "upload queue window already exists (pid $id), nothing to do"
            continue
        }
        $main = [U1Queue]::FrontMainWindow($id, $MainTitle)
        if ($main -eq [IntPtr]::Zero) { $frontSince.Remove($id); continue }
        $now = Get-Date
        if (-not $frontSince[$id]) { $frontSince[$id] = $now }
        if (($now - $frontSince[$id]).TotalMilliseconds -lt $SettleMs) { continue }
        if ($notBefore[$id] -and $now -lt $notBefore[$id]) { continue }
        if (-not [U1Queue]::UserIsIdle($IdleMs)) { continue }

        if (-not [U1Queue]::PressCtrlJ($main)) {
            Say "Windows didn't accept the key press (pid $id)"
        } else {
            $result = Close-QueueWindow $id
            if ($result -ne "missing") {
                $done[$id] = $true
                if ($result -eq "closed") { Say "opened and closed the upload queue window (pid $id)" }
                else { Say "opened the upload queue window but couldn't close it (pid $id)" }
                continue
            }
        }
        $attempts[$id] = 1 + [int]$attempts[$id]
        $notBefore[$id] = (Get-Date).AddSeconds(5 * $attempts[$id])
        if ($attempts[$id] -ge $MaxAttempts) {
            $done[$id] = $true
            Say "gave up: the upload queue window didn't open (pid $id). Press Ctrl+J in BambuStudio before printing"
        }
    }
    Start-Sleep -Milliseconds $PollMs
}
