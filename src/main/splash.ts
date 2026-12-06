import { BrowserWindow } from 'electron'
import { readFileSync } from 'node:fs'
import iconPath from '../../resources/icon-dark.png?asset'

export interface SplashController {
  setProgress: (percent: number, statusText: string) => void
  closeWhenReady: (onClosed: () => void) => void
  destroy: () => void
}

function loadIconDataUri(): string {
  try {
    const buf = readFileSync(iconPath)
    return `data:image/png;base64,${buf.toString('base64')}`
  } catch {
    return ''
  }
}

function buildSplashHtml(iconDataUri: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%;
    height: 100%;
    overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    background: #070d19;
    color: #eef6ff;
    user-select: none;
  }
  .shell {
    position: relative;
    width: 100%;
    height: 100%;
    padding: 28px 30px 24px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    background:
      radial-gradient(ellipse 80% 60% at 15% 0%, rgba(6, 214, 242, 0.16) 0%, transparent 65%),
      radial-gradient(ellipse 70% 60% at 90% 100%, rgba(59, 130, 246, 0.18) 0%, transparent 65%),
      linear-gradient(160deg, #0b1428 0%, #070d19 100%);
    border: 1px solid rgba(56, 189, 248, 0.24);
    border-radius: 14px;
  }
  .header {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .logo {
    width: 52px;
    height: 52px;
    border-radius: 12px;
    box-shadow: 0 0 24px rgba(6, 214, 242, 0.32);
    object-fit: cover;
  }
  .brand-title {
    font-size: 24px;
    font-weight: 800;
    letter-spacing: -0.02em;
    line-height: 1.1;
  }
  .brand-title span { color: #06d6f2; }
  .tagline {
    margin-top: 4px;
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.16em;
    color: #9bb7d8;
    text-transform: uppercase;
  }
  .features-section {
    margin-top: 12px;
  }
  .features-label {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.16em;
    text-transform: uppercase;
    color: #06d6f2;
    margin-bottom: 10px;
  }
  .features-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .feature-card {
    background: rgba(14, 26, 52, 0.72);
    border: 1px solid rgba(56, 189, 248, 0.16);
    border-radius: 10px;
    padding: 9px 11px;
    transition: border-color 250ms ease, background 250ms ease;
  }
  .feature-card.active {
    border-color: rgba(6, 214, 242, 0.55);
    background: rgba(6, 214, 242, 0.1);
  }
  .feature-title {
    font-size: 12px;
    font-weight: 700;
    color: #eef6ff;
  }
  .feature-desc {
    margin-top: 2px;
    font-size: 10.5px;
    color: #9bb7d8;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .progress-wrap {
    margin-top: 14px;
  }
  .progress-meta {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 11px;
    color: #9bb7d8;
    margin-bottom: 7px;
  }
  .progress-pct {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    color: #06d6f2;
    font-weight: 600;
  }
  .progress-track {
    width: 100%;
    height: 6px;
    border-radius: 999px;
    background: rgba(23, 40, 74, 0.9);
    overflow: hidden;
    border: 1px solid rgba(56, 189, 248, 0.15);
  }
  .progress-fill {
    height: 100%;
    width: 12%;
    border-radius: 999px;
    background: linear-gradient(90deg, #0284c7 0%, #06d6f2 100%);
    box-shadow: 0 0 12px rgba(6, 214, 242, 0.6);
    transition: width 260ms cubic-bezier(0.22, 1, 0.36, 1);
  }
</style>
</head>
<body>
  <div class="shell">
    <div class="header">
      ${iconDataUri ? `<img class="logo" src="${iconDataUri}" alt="VeloxGet" />` : ''}
      <div>
        <div class="brand-title">Velox<span>Get</span></div>
        <div class="tagline">FAST. SMART. EFFORTLESS. DOWNLOADS.</div>
      </div>
    </div>

    <div class="features-section">
      <div class="features-label">All-in-One Download Engine</div>
      <div class="features-grid" id="features">
        <div class="feature-card active">
          <div class="feature-title">Multi-Network Turbo</div>
          <div class="feature-desc">Combine Wi-Fi, Ethernet &amp; USB Tether</div>
        </div>
        <div class="feature-card">
          <div class="feature-title">Video &amp; Audio (4K / MP3)</div>
          <div class="feature-desc">YouTube, Facebook, TikTok, X &amp; Vimeo</div>
        </div>
        <div class="feature-card">
          <div class="feature-title">Music &amp; Galleries</div>
          <div class="feature-desc">Spotify, Instagram, Pinterest &amp; Reddit</div>
        </div>
        <div class="feature-card">
          <div class="feature-title">Torrents, Streams &amp; Guard</div>
          <div class="feature-desc">Magnet, .nzb, .m3u8, Cloud &amp; PC Guard</div>
        </div>
      </div>
    </div>

    <div class="progress-wrap">
      <div class="progress-meta">
        <span id="status-text">Initializing VeloxGet...</span>
        <span class="progress-pct" id="pct-text">12%</span>
      </div>
      <div class="progress-track">
        <div class="progress-fill" id="progress-fill"></div>
      </div>
    </div>
  </div>
  <script>
    const cards = Array.from(document.querySelectorAll('.feature-card'));
    let idx = 0;
    setInterval(() => {
      cards[idx].classList.remove('active');
      idx = (idx + 1) % cards.length;
      cards[idx].classList.add('active');
    }, 550);
    window.__veloxSplashUpdate = (pct, text) => {
      const clamped = Math.max(0, Math.min(100, Math.round(pct)));
      document.getElementById('progress-fill').style.width = clamped + '%';
      document.getElementById('pct-text').textContent = clamped + '%';
      if (text) document.getElementById('status-text').textContent = text;
    };
  </script>
</body>
</html>`
}

const MIN_SPLASH_MS = 1800

/** Shows a sleek startup splash window with VeloxGet's feature highlights and loading progress bar. */
export function createSplashWindow(): SplashController {
  const createdAt = Date.now()
  let closed = false

  const win = new BrowserWindow({
    width: 560,
    height: 390,
    frame: false,
    resizable: false,
    movable: true,
    center: true,
    show: false,
    skipTaskbar: false,
    backgroundColor: '#070d19',
    title: 'VeloxGet',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  })

  win.once('ready-to-show', () => {
    if (!closed && !win.isDestroyed()) win.show()
  })

  const html = buildSplashHtml(loadIconDataUri())
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)

  const setProgress = (percent: number, statusText: string): void => {
    if (closed || win.isDestroyed()) return
    const safeText = JSON.stringify(statusText)
    void win.webContents
      .executeJavaScript(`window.__veloxSplashUpdate?.(${Number(percent)}, ${safeText})`)
      .catch(() => {})
  }

  const destroy = (): void => {
    closed = true
    if (!win.isDestroyed()) win.destroy()
  }

  const closeWhenReady = (onClosed: () => void): void => {
    if (closed || win.isDestroyed()) {
      onClosed()
      return
    }
    setProgress(100, 'Ready!')
    const remaining = Math.max(0, MIN_SPLASH_MS - (Date.now() - createdAt))
    setTimeout(() => {
      destroy()
      onClosed()
    }, remaining)
  }

  return { setProgress, closeWhenReady, destroy }
}
