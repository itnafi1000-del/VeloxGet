import { createRequire } from 'node:module'
import type { BrowserWindow } from 'electron'

interface WindowsShutdownApi {
  create: (hwnd: number | bigint, reason: string) => boolean
  destroy: (hwnd: number | bigint) => boolean
}

let cachedApi: WindowsShutdownApi | null | undefined
let currentlyBlocked = false

function getWindowsApi(): WindowsShutdownApi | null {
  if (cachedApi !== undefined) return cachedApi
  if (process.platform !== 'win32') {
    cachedApi = null
    return null
  }
  try {
    const koffi: typeof import('koffi') = createRequire(__filename)('koffi')
    const user32 = koffi.load('user32.dll')
    const create = user32.func(
      'bool __stdcall ShutdownBlockReasonCreate(uintptr_t hWnd, const char16_t *pwszReason)'
    )
    const destroy = user32.func('bool __stdcall ShutdownBlockReasonDestroy(uintptr_t hWnd)')
    cachedApi = { create, destroy }
  } catch {
    cachedApi = null
  }
  return cachedApi
}

function readHwnd(window: BrowserWindow): number | bigint | null {
  try {
    if (window.isDestroyed()) return null
    const buf = window.getNativeWindowHandle()
    if (buf.length >= 8) return buf.readBigUInt64LE(0)
    if (buf.length >= 4) return buf.readUInt32LE(0)
    return null
  } catch {
    return null
  }
}

/** Registers or clears a Windows shutdown block reason on the main window while downloads are active. */
export function setSystemShutdownBlock(
  window: BrowserWindow | null,
  block: boolean,
  reason = 'VeloxGet is actively downloading files.'
): void {
  const api = getWindowsApi()
  if (!api || !window) return
  const hwnd = readHwnd(window)
  if (hwnd === null) return

  try {
    if (block && !currentlyBlocked) {
      api.create(hwnd, reason)
      currentlyBlocked = true
    } else if (!block && currentlyBlocked) {
      api.destroy(hwnd)
      currentlyBlocked = false
    }
  } catch {
    // Ignore native API errors on unsupported environments
  }
}
