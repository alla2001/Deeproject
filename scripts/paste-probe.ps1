# Pastes a known string into a terminal and photographs the result, so "it
# pastes twice" can be seen rather than reasoned about.
#
#   powershell -File scripts/paste-probe.ps1 -ProfileDir <dir> [-Text PASTEPROBE]
#
# Uses a seeded throwaway profile. The click is needed because Ctrl+V only
# reaches xterm when the terminal actually has focus.
param(
  [Parameter(Mandatory = $true)][string]$ProfileDir,
  [string]$Text = "PASTEPROBE",
  [int]$ClickX = 800,
  [int]$ClickY = 620
)

$root = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $root "node_modules\electron\dist\electron.exe"

if (Test-Path $ProfileDir) { Remove-Item -Recurse -Force $ProfileDir }
& node (Join-Path $root "scripts\seed-feature-profile.cjs") $ProfileDir $root | Out-Null

$proc = Start-Process -FilePath $exe -ArgumentList "`"$root`"", "--user-data-dir=$ProfileDir" -PassThru
Write-Output "launched pid=$($proc.Id)"

# The window takes a while: Monaco and the renderer bundle are not small.
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class PasteProbe {
  public delegate bool EP(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EP cb, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, IntPtr e);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }

  // Windows refuses SetForegroundWindow to a process that is not already in
  // front, which is exactly a script's situation. Attaching to the target's
  // input queue lifts that restriction for the duration of the call -- the same
  // trick the app itself uses to hand focus to a docked window.
  public static void ForceForeground(IntPtr h) {
    uint pid;
    uint theirs = GetWindowThreadProcessId(h, out pid);
    uint ours = GetCurrentThreadId();
    AttachThreadInput(ours, theirs, true);
    ShowWindow(h, 9); // SW_RESTORE
    BringWindowToTop(h);
    SetForegroundWindow(h);
    AttachThreadInput(ours, theirs, false);
  }
  // Clicking is also how the window gets activated: Windows refuses
  // SetForegroundWindow to a process that is not already in front, which is
  // exactly the case when a script drives it.
  public static void Click(int x, int y) {
    SetCursorPos(x, y);
    mouse_event(0x0002, 0, 0, 0, IntPtr.Zero);
    mouse_event(0x0004, 0, 0, 0, IntPtr.Zero);
  }
}
"@
$script:wanted = $proc.Id
$script:hit = [IntPtr]::Zero
$cb = [PasteProbe+EP] {
  param($h, $l)
  $q = [uint32]0
  [void][PasteProbe]::GetWindowThreadProcessId($h, [ref]$q)
  if ($q -eq $script:wanted) {
    $sb = New-Object System.Text.StringBuilder 256
    [void][PasteProbe]::GetClassNameW($h, $sb, 256)
    if ($sb.ToString() -eq 'Chrome_WidgetWin_1') { $script:hit = $h; return $false }
  }
  return $true
}
for ($i = 0; $i -lt 120; $i++) {
  $script:hit = [IntPtr]::Zero
  [void][PasteProbe]::EnumWindows($cb, [IntPtr]::Zero)
  if ($script:hit -ne [IntPtr]::Zero -and [PasteProbe]::IsWindowVisible($script:hit)) { break }
  Start-Sleep -Milliseconds 500
}
if ($script:hit -eq [IntPtr]::Zero) {
  Write-Output "the window never appeared"
  try { Stop-Process -Id $proc.Id -Force } catch {}
  exit 1
}
Start-Sleep -Seconds 5

Set-Clipboard -Value $Text
Write-Output "clipboard = '$Text'"

[PasteProbe]::ForceForeground($script:hit)
Start-Sleep -Milliseconds 800

$rect = New-Object PasteProbe+RECT
[void][PasteProbe]::GetWindowRect($script:hit, [ref]$rect)
$screenX = $rect.Left + $ClickX
$screenY = $rect.Top + $ClickY
[PasteProbe]::Click($screenX, $screenY)
Start-Sleep -Milliseconds 1200

# Activation can lose a race with the click, so give it a few goes rather than
# failing on the first sample.
$fg = [IntPtr]::Zero
for ($i = 0; $i -lt 6; $i++) {
  $fg = [PasteProbe]::GetForegroundWindow()
  if ([int64]$fg -eq [int64]$script:hit) { break }
  [PasteProbe]::ForceForeground($script:hit)
  [PasteProbe]::Click($screenX, $screenY)
  Start-Sleep -Milliseconds 700
}
Write-Output ("window   = 0x{0:X}" -f [int64]$script:hit)
Write-Output ("foreground = 0x{0:X}" -f [int64]$fg)
Write-Output ("clicked window({0},{1}) screen({2},{3})" -f $ClickX, $ClickY, $screenX, $screenY)
if ([int64]$fg -ne [int64]$script:hit) {
  Write-Output "could not put the window in front; the keystroke would go elsewhere"
  try { Stop-Process -Id $proc.Id -Force } catch {}
  exit 1
}

Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait("^v")
Start-Sleep -Seconds 2

$shot = Join-Path $ProfileDir "paste.png"
& (Join-Path $root "scripts\screenshot.ps1") -ProcId $proc.Id -Out $shot | Out-Null
& (Join-Path $root "scripts\crop.ps1") -In $shot -Out (Join-Path $ProfileDir "paste-crop.png") `
  -X 555 -Y 500 -W 520 -H 140 -Scale 2 | Out-Null
Write-Output ("cropped to " + (Join-Path $ProfileDir "paste-crop.png"))

try { Stop-Process -Id $proc.Id -Force } catch {}
