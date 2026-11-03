import { desktopCapturer, screen } from 'electron'
import type { DesktopWindow } from '@shared/types'
import { embedManager } from './embed'

/**
 * Mouse, keyboard and screen, for a session that needs the whole machine.
 *
 * This is the sharpest tool in the app by some distance. Everything else here
 * is scoped to a board, a forum, a repository; this one can click anything on
 * the desktop, and there is no undo for a click. So it is built to be refused
 * by default and only work while something has deliberately turned it on —
 * `arm()` is not decoration, and the MCP layer never grants these tools to the
 * unattended agents at all.
 *
 * Input goes through user32 via koffi, which is already a dependency for window
 * docking, so no new native code. Text is sent as Unicode code units rather
 * than virtual keys: a virtual key means whatever the current keyboard layout
 * says it means, and an agent typing an email address on an AZERTY layout
 * should not produce something else.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type Fn = (...args: any[]) => any

let user32: Record<string, Fn> | null = null
let koffiLib: typeof import('koffi') | null = null
let loadError: string | null = null

/** Windows x64: sizeof(INPUT). Checked rather than assumed; see `load`. */
const INPUT_SIZE = 40

const KEYEVENTF_KEYUP = 0x0002
const KEYEVENTF_UNICODE = 0x0004
const INPUT_KEYBOARD = 1

const MOUSEEVENTF = {
  leftDown: 0x0002,
  leftUp: 0x0004,
  rightDown: 0x0008,
  rightUp: 0x0010,
  middleDown: 0x0020,
  middleUp: 0x0040,
  wheel: 0x0800
}

/** Keys worth naming, so a model does not have to know virtual key codes. */
const NAMED_KEYS: Record<string, number> = {
  enter: 0x0d,
  return: 0x0d,
  tab: 0x09,
  escape: 0x1b,
  esc: 0x1b,
  backspace: 0x08,
  delete: 0x2e,
  space: 0x20,
  up: 0x26,
  down: 0x28,
  left: 0x25,
  right: 0x27,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pagedown: 0x22,
  ctrl: 0x11,
  control: 0x11,
  alt: 0x12,
  shift: 0x10,
  win: 0x5b,
  f1: 0x70,
  f2: 0x71,
  f3: 0x72,
  f4: 0x73,
  f5: 0x74,
  f6: 0x75,
  f7: 0x76,
  f8: 0x77,
  f9: 0x78,
  f10: 0x79,
  f11: 0x7a,
  f12: 0x7b
}

function load(): boolean {
  if (user32) return true
  if (loadError) return false
  try {
    const koffi = require('koffi') as typeof import('koffi')
    koffiLib = koffi
    const u = koffi.load('user32.dll')

    /*
      INPUT is a tagged union whose largest arm is MOUSEINPUT, so the keyboard
      arm has to be padded out to the union's full width or the array stride
      SendInput walks will be wrong — and a wrong stride here reads arbitrary
      memory as a keystroke. The trailing field is that padding, and the size
      is asserted below rather than trusted.
    */
    koffi.struct('KEYINPUT', {
      type: 'uint32',
      _union: 'uint32',
      wVk: 'uint16',
      wScan: 'uint16',
      dwFlags: 'uint32',
      time: 'uint32',
      dwExtraInfo: 'uintptr',
      _tail: 'uint64'
    })
    const size = koffi.sizeof('KEYINPUT')
    if (size !== INPUT_SIZE) {
      loadError = `INPUT is ${size} bytes here, expected ${INPUT_SIZE}; refusing to send input.`
      console.error('[desktop]', loadError)
      return false
    }

    user32 = {
      SendInput: u.func('uint32 __stdcall SendInput(uint32 n, KEYINPUT *inputs, int size)'),
      SetCursorPos: u.func('bool __stdcall SetCursorPos(int x, int y)'),
      GetCursorPos: u.func('bool __stdcall GetCursorPos(void *point)'),
      mouse_event: u.func(
        'void __stdcall mouse_event(uint32 flags, int dx, int dy, int data, uintptr extra)'
      ),
      keybd_event: u.func('void __stdcall keybd_event(uint8 vk, uint8 scan, uint32 flags, uintptr extra)')
    }
    return true
  } catch (err) {
    loadError = err instanceof Error ? err.message : String(err)
    console.error('[desktop] FFI unavailable:', loadError)
    return false
  }
}

// ---- the safety catch ------------------------------------------------------

let armed = false

/**
 * Nothing below does anything until this is true.
 *
 * Separate from the MCP grant on purpose: the grant decides whether a session
 * is *offered* these tools, this decides whether the machine will act on them
 * at all. Two switches, because one switch left on by accident is how an agent
 * ends up driving a desktop nobody is watching.
 */
export function armDesktop(next: boolean): void {
  armed = next
  console.log(`[desktop] control ${next ? 'armed' : 'disarmed'}`)
}

export function desktopArmed(): boolean {
  return armed
}

function guard(): string | null {
  if (!armed) {
    return 'Desktop control is switched off. Turn it on in Deeproject under Settings → Desktop control; it is off by default and does not stay on across restarts.'
  }
  if (!load()) return loadError ?? 'The input library did not load.'
  return null
}

// ---- screen ----------------------------------------------------------------

/** What is on screen, as a PNG, scaled down to something a model can read. */
export async function desktopShot(maxWidth = 1400): Promise<{
  ok: boolean
  error?: string
  png?: Buffer
  width?: number
  height?: number
}> {
  if (!armed) return { ok: false, error: guard()! }
  try {
    const display = screen.getPrimaryDisplay()
    const full = {
      width: Math.round(display.size.width * display.scaleFactor),
      height: Math.round(display.size.height * display.scaleFactor)
    }
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: full })
    const source = sources[0]
    if (!source) return { ok: false, error: 'No screen was returned by the capturer.' }

    const shot =
      source.thumbnail.getSize().width > maxWidth
        ? source.thumbnail.resize({ width: maxWidth })
        : source.thumbnail
    const size = shot.getSize()
    return { ok: true, png: shot.toPNG(), width: size.width, height: size.height }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** The desktop's own coordinate space, so a model can aim inside it. */
export function screenSize(): { width: number; height: number } {
  const d = screen.getPrimaryDisplay()
  return {
    width: Math.round(d.size.width * d.scaleFactor),
    height: Math.round(d.size.height * d.scaleFactor)
  }
}

// ---- pointer ---------------------------------------------------------------

export function desktopMove(x: number, y: number): { ok: boolean; error?: string } {
  const blocked = guard()
  if (blocked) return { ok: false, error: blocked }
  user32!.SetCursorPos(Math.round(x), Math.round(y))
  return { ok: true }
}

export function desktopClick(
  x: number | null,
  y: number | null,
  button: 'left' | 'right' | 'middle',
  double: boolean
): { ok: boolean; error?: string } {
  const blocked = guard()
  if (blocked) return { ok: false, error: blocked }

  if (x !== null && y !== null) {
    user32!.SetCursorPos(Math.round(x), Math.round(y))
  }
  const down =
    button === 'right'
      ? MOUSEEVENTF.rightDown
      : button === 'middle'
        ? MOUSEEVENTF.middleDown
        : MOUSEEVENTF.leftDown
  const up =
    button === 'right'
      ? MOUSEEVENTF.rightUp
      : button === 'middle'
        ? MOUSEEVENTF.middleUp
        : MOUSEEVENTF.leftUp

  const press = (): void => {
    user32!.mouse_event(down, 0, 0, 0, 0)
    user32!.mouse_event(up, 0, 0, 0, 0)
  }
  press()
  if (double) press()
  return { ok: true }
}

export function desktopScroll(amount: number): { ok: boolean; error?: string } {
  const blocked = guard()
  if (blocked) return { ok: false, error: blocked }
  // One notch is 120; the sign is the direction.
  user32!.mouse_event(MOUSEEVENTF.wheel, 0, 0, Math.round(amount) * 120, 0)
  return { ok: true }
}

// ---- keyboard --------------------------------------------------------------

function unicodeInput(unit: number, up: boolean): Record<string, unknown> {
  return {
    type: INPUT_KEYBOARD,
    _union: 0,
    wVk: 0,
    wScan: unit,
    dwFlags: KEYEVENTF_UNICODE | (up ? KEYEVENTF_KEYUP : 0),
    time: 0,
    dwExtraInfo: 0,
    _tail: 0
  }
}

/**
 * Type literal text.
 *
 * Sent as UTF-16 code units with KEYEVENTF_UNICODE, which bypasses the
 * keyboard layout entirely — the character that arrives is the character
 * asked for, whatever the machine is set to. Surrogate pairs work because each
 * half is its own code unit and Windows reassembles them.
 */
export function desktopType(text: string): { ok: boolean; error?: string; typed?: number } {
  const blocked = guard()
  if (blocked) return { ok: false, error: blocked }
  if (!text) return { ok: true, typed: 0 }

  const inputs: Record<string, unknown>[] = []
  for (const unit of Array.from({ length: text.length }, (_, i) => text.charCodeAt(i))) {
    inputs.push(unicodeInput(unit, false), unicodeInput(unit, true))
  }

  // In batches: SendInput takes an array, and a very long string in one call
  // is more likely to be dropped by a window that cannot keep up.
  const BATCH = 200
  for (let i = 0; i < inputs.length; i += BATCH) {
    const slice = inputs.slice(i, i + BATCH)
    user32!.SendInput(slice.length, slice, INPUT_SIZE)
  }
  return { ok: true, typed: text.length }
}

/**
 * Press a chord such as "ctrl+s" or a single named key such as "enter".
 *
 * Virtual keys rather than Unicode here, because a shortcut is a key position
 * and not a character — Ctrl+S has to be the S key, not the letter s.
 */
export function desktopKey(combo: string): { ok: boolean; error?: string } {
  const blocked = guard()
  if (blocked) return { ok: false, error: blocked }

  const parts = combo
    .toLowerCase()
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length === 0) return { ok: false, error: 'No key given.' }

  const codes: number[] = []
  for (const part of parts) {
    if (NAMED_KEYS[part] !== undefined) codes.push(NAMED_KEYS[part])
    else if (part.length === 1) codes.push(part.toUpperCase().charCodeAt(0))
    else return { ok: false, error: `"${part}" is not a key I know.` }
  }

  // Modifiers down in order, the key, then everything up in reverse — the
  // order a keyboard actually produces.
  for (const code of codes) user32!.keybd_event(code, 0, 0, 0)
  for (const code of [...codes].reverse()) user32!.keybd_event(code, 0, KEYEVENTF_KEYUP, 0)
  return { ok: true }
}

// ---- windows ---------------------------------------------------------------

/** Every visible window, so a session can find the app it means to drive. */
export function desktopWindows(): DesktopWindow[] {
  if (!armed) return []
  const front = embedManager.foreground()
  return embedManager.list().map((w) => ({
    hwnd: w.hwnd,
    title: w.title,
    exe: w.exe.split(/[\\/]/).pop() ?? w.exe,
    className: w.className,
    focused: w.hwnd === front
  }))
}

/**
 * Whichever window the keyboard is pointed at.
 *
 * Typing and chords go wherever this points, so it is the one fact that
 * explains a keystroke landing in the wrong place.
 */
export function foregroundWindow(): number {
  return embedManager.foreground()
}

/** Bring a window to the front before clicking into it. */
export function desktopFocus(hwnd: number): { ok: boolean; error?: string } {
  const blocked = guard()
  if (blocked) return { ok: false, error: blocked }
  const ok = embedManager.bringToFront(hwnd)
  return ok ? { ok: true } : { ok: false, error: 'That window could not be brought to the front.' }
}

export function desktopUnavailableReason(): string | null {
  return load() ? null : (loadError ?? 'The input library did not load.')
}

void koffiLib
