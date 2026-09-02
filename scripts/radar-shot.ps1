# Opens the radar panel in a throwaway profile and photographs it, so the
# digest layout can be reviewed without waiting for a real run.
param(
  [Parameter(Mandatory = $true)][string]$ProfileDir,
  [int]$StartupSeconds = 60
)

$root = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $root "node_modules\electron\dist\electron.exe"

Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class RShot {
  public delegate bool EP(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EP cb, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, IntPtr e);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public static void Click(int x, int y) {
    SetCursorPos(x, y);
    mouse_event(0x0002, 0, 0, 0, IntPtr.Zero);
    mouse_event(0x0004, 0, 0, 0, IntPtr.Zero);
  }
  // Windows refuses SetForegroundWindow to a process that is not already in
  // front, which is exactly a script's situation.
  public static void Front(IntPtr h) {
    uint pid; uint theirs = GetWindowThreadProcessId(h, out pid);
    uint ours = GetCurrentThreadId();
    AttachThreadInput(ours, theirs, true);
    ShowWindow(h, 9); BringWindowToTop(h); SetForegroundWindow(h);
    AttachThreadInput(ours, theirs, false);
  }
}
"@

$proc = Start-Process -FilePath $exe -ArgumentList "`"$root`"", "--user-data-dir=$ProfileDir" -PassThru
Write-Output "launched pid=$($proc.Id)"

$script:wanted = $proc.Id
$script:hit = [IntPtr]::Zero
$cb = [RShot+EP] {
  param($h, $l)
  $q = [uint32]0
  [void][RShot]::GetWindowThreadProcessId($h, [ref]$q)
  if ($q -eq $script:wanted) {
    $sb = New-Object System.Text.StringBuilder 256
    [void][RShot]::GetClassNameW($h, $sb, 256)
    if ($sb.ToString() -eq 'Chrome_WidgetWin_1') { $script:hit = $h; return $false }
  }
  return $true
}
for ($i = 0; $i -lt $StartupSeconds * 2; $i++) {
  $script:hit = [IntPtr]::Zero
  [void][RShot]::EnumWindows($cb, [IntPtr]::Zero)
  if ($script:hit -ne [IntPtr]::Zero -and [RShot]::IsWindowVisible($script:hit)) { break }
  Start-Sleep -Milliseconds 500
}
if ($script:hit -eq [IntPtr]::Zero) { Write-Output "the window never appeared"; exit 1 }

[RShot]::Front($script:hit)
Start-Sleep -Seconds 3

# The Radar button sits in the sidebar footer, second row from the bottom.
$rect = New-Object RShot+RECT
[void][RShot]::GetWindowRect($script:hit, [ref]$rect)
$h = $rect.Bottom - $rect.Top
[RShot]::Click($rect.Left + 190, $rect.Top + $h - 62)
Start-Sleep -Seconds 4

& (Join-Path $root "scripts\screenshot.ps1") -ProcId $proc.Id -Out (Join-Path $ProfileDir "radar.png")
Write-Output "done"
