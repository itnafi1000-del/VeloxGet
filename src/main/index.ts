import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import {
  app,
  BrowserWindow,
  Menu,
  nativeTheme,
  shell
} from 'electron'
import { join } from 'path'
import icon from '../../resources/icon-dark.png?asset'
import { registerIpcHandlers } from './ipc/handlers'
import { startBridge } from './browserBridge'
import { setSystemShutdownBlock } from './shutdownBlocker'
import { createSplashWindow, type SplashController } from './splash'
import { acceptedLink, bringForward, linkFromArgs, offerLink } from './openLinks'
import {
  loadSettings,
  loadThemeSource,
  migrateLegacyNetworkPreferences,
  sealProxyPasswords
} from './settings'
import { startUpdater } from './updater'
import { testKnobs } from './testKnobs'
import type { DownloadManager } from './download/downloadManager'
import { cleanupAllEngineProcesses } from './engines/engineRegistry'

import { observeExit, reportFailure, setReporting } from './reporting'

// In dev mode the app runs as the raw `electron` binary, which otherwise shows "Electron" in
// the Dock tooltip/menu bar — must be set before the app is ready. Packaged builds already get
// this from electron-builder's productName, but setting it here keeps dev and packaged in sync.
app.setName('VeloxGet')

// Each e2e test runs against its own throwaway userData folder (downloads, manifests, settings).
if (testKnobs.userDataDir) app.setPath('userData', testKnobs.userDataDir)

// One Plexo at a time (per userData folder, so parallel e2e runs each have their own): a second
// launch — a magnet link clicked, a .torrent opened — hands its link to the first and exits.
if (!app.requestSingleInstanceLock()) app.exit(0)

let mainWindow: BrowserWindow | null = null
let downloadManager: DownloadManager | null = null
let splash: SplashController | null = null
let quitAfterSuspending = false
let isQuitting = false

/** Only once the app is ready. */
function ensureWindow(): BrowserWindow {
  if (!mainWindow || mainWindow.isDestroyed()) createWindow()
  return mainWindow as BrowserWindow
}

/** A link the OS handed over goes to the window's link field (see openLinks.ts). */
function offer(candidate: string): void {
  const link = acceptedLink(candidate)
  if (!link) return
  // Before the app is ready the link waits; the window takes it once it opens.
  offerLink({ url: link }, app.isReady() ? ensureWindow() : null)
}

// A plexo:// link from the browser extension arrives here too, with no link in it.
app.on('second-instance', (_event, argv) => {
  const link = linkFromArgs(argv)
  if (link) return offer(link)
  bringForward(ensureWindow())
})
// macOS hands links over as events, and may do so before the app is ready.
app.on('open-url', (event, url) => {
  event.preventDefault()
  offer(url)
})
app.on('open-file', (event, path) => {
  event.preventDefault()
  offer(path)
})
// Windows and Linux put the first launch's link on its command line.
const launchLink = linkFromArgs(process.argv)
if (launchLink) offer(launchLink)

/** The Windows/Linux window controls, in the title bar's colors (main.css's --bg-secondary and
 * --text) for the theme in use, at its height. */
function titleBarOverlay(): Electron.TitleBarOverlayOptions {
  const dark = nativeTheme.shouldUseDarkColors
  return {
    color: dark ? '#0b1222' : '#f4f7fb',
    symbolColor: dark ? '#e2f1ff' : '#0f172a',
    height: 44
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 880,
    minHeight: 620,
    show: false,
    autoHideMenuBar: true,
    title: 'VeloxGet',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#070d19' : '#f4f7fb',
    ...(process.platform !== 'darwin' ? { icon } : {}),
    // One title bar on every OS: the renderer's own strip (see TitleBar.tsx), with the OS's
    // window controls over it — macOS's traffic lights, or the minimize/maximize/close that
    // Windows and Linux draw over the strip's right end.
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? // Center the 14px native buttons in the renderer’s 32px macOS title bar.
        { trafficLightPosition: { x: 16, y: 9 } }
      : { titleBarOverlay: titleBarOverlay() }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // A hidden e2e window would otherwise have its timers throttled.
      backgroundThrottling: !testKnobs.hideWindow
    }
  })

  mainWindow.webContents.on('preload-error', (_event, _path, error) =>
    reportFailure('preload', error)
  )

  mainWindow.on('ready-to-show', () => {
    if (testKnobs.hideWindow) return
    if (splash) {
      const activeSplash = splash
      splash = null
      activeSplash.closeWhenReady(() => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show()
      })
    } else {
      mainWindow?.show()
    }
  })

  mainWindow.on('session-end', () => {
    isQuitting = true
  })
  mainWindow.on('query-session-end', (event) => {
    if (!isQuitting && downloadManager?.shouldBlockShutdown()) {
      event.preventDefault()
    }
  })

  mainWindow.on('close', () => {
    isQuitting = true
    setSystemShutdownBlock(mainWindow, false)
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    // Only hand http(s) links to the OS shell — an arbitrary scheme (e.g. a custom protocol
    // handler) reaching shell.openExternal is a known Electron risk if this ever fires with
    // attacker- or server-influenced data.
    if (/^https?:/i.test(details.url)) void shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // Electron shows no right-click menu of its own: give every text field Cut/Copy/Paste, and any
  // selected text Copy.
  mainWindow.webContents.on('context-menu', (_, { isEditable, selectionText, editFlags }) => {
    const template: Electron.MenuItemConstructorOptions[] = isEditable
      ? [
          { role: 'cut', enabled: editFlags.canCut },
          { role: 'copy', enabled: editFlags.canCopy },
          { role: 'paste', enabled: editFlags.canPaste },
          { type: 'separator' },
          { role: 'selectAll', enabled: editFlags.canSelectAll }
        ]
      : selectionText.trim()
        ? [{ role: 'copy' }]
        : []
    if (template.length) Menu.buildFromTemplate(template).popup()
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(async () => {
  observeExit()
  if (!testKnobs.hideWindow) {
    splash = createSplashWindow()
    splash.setProgress(20, 'Loading VeloxGet preferences...')
  }
  await setReporting((await loadSettings()).v1ErrorReporting === true)
  electronApp.setAppUserModelId('com.veloxget.app')

  // A failed move keeps the old file, to retry next launch — it must never stop the window opening.
  await migrateLegacyNetworkPreferences().catch((error) => {
    reportFailure('preferences', error)
    console.error('[plexo] failed to migrate network-preferences.json', error)
  })
  // Proxy passwords an older version saved in the clear. Failing, they stay as they were, to be
  // sealed by the next save or launch.
  await sealProxyPasswords().catch((error) =>
    console.error('[plexo] failed to seal proxy passwords', error)
  )

  // The macOS About window (Plexo › About Plexo); its copyright comes from electron-builder.yml.
  app.setAboutPanelOptions({
    credits: 'Developed by Anmol Kapil.\nmacOS code signing provided by Dhananjay Bhosale.'
  })

  // Applied before the window is created so the initial background/icon already match —
  // the saved preference otherwise only takes effect on the next 'updated' event.
  nativeTheme.themeSource = await loadThemeSource()

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  splash?.setProgress(55, 'Initializing download & media engines...')
  downloadManager = registerIpcHandlers(() => mainWindow)
  splash?.setProgress(80, 'Preparing VeloxGet interface...')
  void startBridge({
    manager: downloadManager,
    offer: (link) => offerLink(link, ensureWindow())
  }).catch((error) => {
    reportFailure('bridge', error)
    console.error('[plexo] browser bridge failed to start', error)
  })
  // Unlike magnet:, plexo:// is Plexo's own, so registering it takes nothing from another app. A
  // development build has no fixed path to register.
  if (app.isPackaged) app.setAsDefaultProtocolClient('plexo')

  nativeTheme.on('updated', () => {
    mainWindow?.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#070d19' : '#f4f7fb')
    if (process.platform !== 'darwin') mainWindow?.setTitleBarOverlay(titleBarOverlay())
  })

  createWindow()
  if (testKnobs.hideWindow) app.dock?.hide()
  startUpdater(() => mainWindow, (await loadSettings()).autoUpdate !== false)

  app.on('activate', function () {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    } else if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('before-quit', (event) => {
  isQuitting = true
  if (quitAfterSuspending || !downloadManager) return

  event.preventDefault()

  // Guarantee the process exits even if suspending hangs
  const forceQuitTimeout = setTimeout(() => {
    void Promise.race([
      cleanupAllEngineProcesses().catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 800))
    ]).finally(() => {
      quitAfterSuspending = true
      app.exit(0)
    })
  }, 3000)

  void downloadManager
    .suspendAll()
    .finally(() => cleanupAllEngineProcesses().catch(() => undefined))
    .finally(() => {
      clearTimeout(forceQuitTimeout)
      quitAfterSuspending = true
      app.exit(0)
    })
})

app.on('window-all-closed', () => {
  isQuitting = true
  app.quit()
})
