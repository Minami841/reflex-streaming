$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms

Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Collections.Generic;
public static class ReflexInput {
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion U; }
  [StructLayout(LayoutKind.Explicit)] public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [DllImport("user32.dll", SetLastError=true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool SetPhysicalCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern int ShowCursor(bool show);
  public const uint INPUT_MOUSE=0, INPUT_KEYBOARD=1, KEYEVENTF_KEYUP=2, MOUSEEVENTF_LEFTDOWN=2, MOUSEEVENTF_LEFTUP=4, MOUSEEVENTF_RIGHTDOWN=8, MOUSEEVENTF_RIGHTUP=16, MOUSEEVENTF_MIDDLEDOWN=32, MOUSEEVENTF_MIDDLEUP=64, MOUSEEVENTF_MOVE=1, MOUSEEVENTF_WHEEL=0x0800;
  public static void Key(ushort key, bool down) { var input=new INPUT[1]; input[0].type=INPUT_KEYBOARD; input[0].U.ki.wVk=key; input[0].U.ki.dwFlags=down?0:KEYEVENTF_KEYUP; SendInput(1,input,Marshal.SizeOf(typeof(INPUT))); }
  public static void Mouse(uint flags) { Mouse(flags, 0, 0, 0); }
  public static void Mouse(uint flags, int dx, int dy, int wheel) { var input=new INPUT[1]; input[0].type=INPUT_MOUSE; input[0].U.mi.dwFlags=flags; input[0].U.mi.dx=dx; input[0].U.mi.dy=dy; input[0].U.mi.mouseData=unchecked((uint)wheel); SendInput(1,input,Marshal.SizeOf(typeof(INPUT))); }
}
'@

function Get-VirtualKey([string]$code, [string]$key) {
  $map = @{ Space=0x20; Enter=0x0D; Escape=0x1B; Tab=0x09; Backspace=0x08; ArrowLeft=0x25; ArrowUp=0x26; ArrowRight=0x27; ArrowDown=0x28; ShiftLeft=0xA0; ShiftRight=0xA1; ControlLeft=0xA2; ControlRight=0xA3; AltLeft=0xA4; AltRight=0xA5; CapsLock=0x14; Insert=0x2D; Delete=0x2E; Home=0x24; End=0x23; PageUp=0x21; PageDown=0x22 }
  if ($code -match '^F([1-9]|1[0-2])$') { return [uint16](0x6F + [int]$Matches[1]) }
  if ($map.ContainsKey($code)) { return [uint16]$map[$code] }
  if ($code -match '^Key([A-Z])$') { return [uint16][char]$Matches[1] }
  if ($code -match '^Digit([0-9])$') { return [uint16](0x30 + [int]$Matches[1]) }
  if ($code -match '^Numpad([0-9])$') { return [uint16](0x60 + [int]$Matches[1]) }
  return $null
}

$pressedKeys = [System.Collections.Generic.HashSet[int]]::new()
$pressedButtons = [System.Collections.Generic.HashSet[int]]::new()
$cursorHideCount = 0
do {
  $cursorHideCount += 1
  $cursorDisplayCount = [ReflexInput]::ShowCursor($false)
} while ($cursorDisplayCount -ge 0)
$gamepad = $null
$gamepadClient = $null
$gamepadMasks = @(0x1000,0x2000,0x4000,0x8000,0x100,0x200,0,0,0x20,0x10,0x40,0x80,1,2,4,8,0x400)
if ($env:REFLEX_VIGEM_CLIENT_DLL -and [System.IO.File]::Exists($env:REFLEX_VIGEM_CLIENT_DLL)) {
  try {
    Add-Type -Path $env:REFLEX_VIGEM_CLIENT_DLL -ErrorAction Stop
    $gamepadClient = [Nefarius.ViGEm.Client.ViGEmClient]::new()
    $gamepad = $gamepadClient.CreateXbox360Controller()
    $gamepad.AutoSubmitReport = $false
    $gamepad.Connect()
    [Console]::WriteLine('GAMEPAD_READY')
  } catch {
    $gamepad = $null
    [Console]::WriteLine('GAMEPAD_UNAVAILABLE')
  }
}

function Set-GamepadState($report) {
  if ($null -eq $gamepad) { return }
  $mask = 0
  for ($index = 0; $index -lt $gamepadMasks.Count; $index++) {
    if ($report.buttons[$index] -ge 0.5) { $mask = $mask -bor $gamepadMasks[$index] }
  }
  $gamepad.SetButtonsFull([uint16]$mask)
  $axes = @(
    [Nefarius.ViGEm.Client.Targets.Xbox360.Xbox360Axis]::LeftThumbX,
    [Nefarius.ViGEm.Client.Targets.Xbox360.Xbox360Axis]::LeftThumbY,
    [Nefarius.ViGEm.Client.Targets.Xbox360.Xbox360Axis]::RightThumbX,
    [Nefarius.ViGEm.Client.Targets.Xbox360.Xbox360Axis]::RightThumbY
  )
  $directions = @(1,-1,1,-1)
  for ($index = 0; $index -lt $axes.Count; $index++) {
    $value = [Math]::Max(-32768, [Math]::Min(32767, [double]$report.axes[$index] * $directions[$index] * 32768))
    $gamepad.SetAxisValue($axes[$index], [int16]$value)
  }
  $gamepad.SetSliderValue([Nefarius.ViGEm.Client.Targets.Xbox360.Xbox360Slider]::LeftTrigger, [byte]([double]$report.buttons[6] * 255))
  $gamepad.SetSliderValue([Nefarius.ViGEm.Client.Targets.Xbox360.Xbox360Slider]::RightTrigger, [byte]([double]$report.buttons[7] * 255))
  $gamepad.SubmitReport()
}

while ($line = [Console]::ReadLine()) {
  try {
    $message = $line | ConvertFrom-Json
    if ($message.type -eq 'gamepad-state') {
      try {
        Set-GamepadState $message
      } catch {
        if ($null -ne $gamepad) { try { $gamepad.Disconnect() } catch {} }
        $gamepad = $null
        [Console]::WriteLine('GAMEPAD_UNAVAILABLE')
      }
    } elseif ($message.type -eq 'key') {
      $virtualKey = Get-VirtualKey $message.code $message.key
      if ($null -ne $virtualKey -and @('down','up') -contains $message.phase) {
        $virtualCode = [int]$virtualKey
        if ($message.phase -eq 'down') { $pressedKeys.Add($virtualCode) | Out-Null } else { $pressedKeys.Remove($virtualCode) | Out-Null }
        [ReflexInput]::Key($virtualKey, $message.phase -eq 'down')
      }
    } elseif ($message.type -eq 'pointer') {
      if ($null -ne $message.absoluteX -and $null -ne $message.absoluteY) {
        [ReflexInput]::SetPhysicalCursorPos([int]$message.absoluteX, [int]$message.absoluteY) | Out-Null
      } elseif ($null -ne $message.x -and $null -ne $message.y) {
        $width = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Width
        $height = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Height
        $normalizedX = [Math]::Max(0, [Math]::Min(1, [double]$message.x))
        $normalizedY = [Math]::Max(0, [Math]::Min(1, [double]$message.y))
        [ReflexInput]::SetCursorPos([int]($normalizedX * ($width - 1)), [int]($normalizedY * ($height - 1))) | Out-Null
      }
      if (@(0,1,2) -contains $message.button -and @('down','up') -contains $message.phase) {
        $buttonCode = [int]$message.button
        if ($message.phase -eq 'down') { $pressedButtons.Add($buttonCode) | Out-Null } else { $pressedButtons.Remove($buttonCode) | Out-Null }
        $flags = if ($message.button -eq 0) { if ($message.phase -eq 'down') { [ReflexInput]::MOUSEEVENTF_LEFTDOWN } else { [ReflexInput]::MOUSEEVENTF_LEFTUP } } elseif ($message.button -eq 2) { if ($message.phase -eq 'down') { [ReflexInput]::MOUSEEVENTF_RIGHTDOWN } else { [ReflexInput]::MOUSEEVENTF_RIGHTUP } } else { if ($message.phase -eq 'down') { [ReflexInput]::MOUSEEVENTF_MIDDLEDOWN } else { [ReflexInput]::MOUSEEVENTF_MIDDLEUP } }
        [ReflexInput]::Mouse($flags)
      }
    } elseif ($message.type -eq 'pointer-motion' -and $null -ne $message.dx -and $null -ne $message.dy) {
      $dx = [int][Math]::Max(-32768, [Math]::Min(32767, [double]$message.dx))
      $dy = [int][Math]::Max(-32768, [Math]::Min(32767, [double]$message.dy))
      [ReflexInput]::Mouse([ReflexInput]::MOUSEEVENTF_MOVE, $dx, $dy, 0)
    } elseif ($message.type -eq 'pointer-motion' -and $null -ne $message.absoluteX -and $null -ne $message.absoluteY) {
      [ReflexInput]::SetPhysicalCursorPos([int]$message.absoluteX, [int]$message.absoluteY) | Out-Null
    } elseif ($message.type -eq 'pointer-motion' -and $null -ne $message.x -and $null -ne $message.y) {
      $width = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Width
      $height = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds.Height
      [ReflexInput]::SetCursorPos([int]([Math]::Max(0, [Math]::Min(1, [double]$message.x)) * ($width - 1)), [int]([Math]::Max(0, [Math]::Min(1, [double]$message.y)) * ($height - 1))) | Out-Null
    } elseif ($message.type -eq 'wheel' -and $null -ne $message.deltaY) {
      $scrollAmount = [Math]::Max(-1200, [Math]::Min(1200, [int]$message.deltaY))
      [ReflexInput]::Mouse([ReflexInput]::MOUSEEVENTF_WHEEL, 0, 0, -$scrollAmount)
    }
  } catch {
  }
}

foreach ($virtualCode in $pressedKeys) { [ReflexInput]::Key([uint16]$virtualCode, $false) }
if ($pressedButtons.Contains(0)) { [ReflexInput]::Mouse([ReflexInput]::MOUSEEVENTF_LEFTUP) }
if ($pressedButtons.Contains(1)) { [ReflexInput]::Mouse([ReflexInput]::MOUSEEVENTF_MIDDLEUP) }
if ($pressedButtons.Contains(2)) { [ReflexInput]::Mouse([ReflexInput]::MOUSEEVENTF_RIGHTUP) }
if ($null -ne $gamepad) {
  $gamepad.ResetReport()
  $gamepad.SubmitReport()
  $gamepad.Disconnect()
}
if ($null -ne $gamepadClient) { $gamepadClient.Dispose() }
for ($index = 0; $index -lt $cursorHideCount; $index++) { [ReflexInput]::ShowCursor($true) | Out-Null }
