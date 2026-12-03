<p align="center">
  <img src="build/icon.png" width="128" alt="VeloxGet icon">
</p>

<h1 align="center">VeloxGet</h1>

<p align="center">
  <strong>FAST. SMART. EFFORTLESS. DOWNLOADS.</strong><br>
  Download files, torrents, Usenet NZBs, and Telegram media faster by combining all your internet connections in parallel.
</p>

<p align="center">
  <a href="https://github.com/itnafi1000-del/VeloxGet/releases/latest"><img src="https://img.shields.io/github/v/release/itnafi1000-del/VeloxGet?label=release&color=06d6f2" alt="Latest release"></a>
  <a href="https://github.com/itnafi1000-del/VeloxGet/releases"><img src="https://img.shields.io/github/downloads/itnafi1000-del/VeloxGet/total?color=0284c7" alt="Downloads"></a>
  <a href="#build-from-source"><img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-0c172c" alt="Windows, macOS and Linux"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/itnafi1000-del/VeloxGet" alt="MIT license"></a>
</p>

---

## What is VeloxGet?

**VeloxGet** is a cross-platform multi-network download manager built with Electron, React, TypeScript, and Tailwind CSS. It combines Wi-Fi, Ethernet, USB-tethered mobile data, and any other available network adapters on your computer to boost download speeds—without needing a VPN or virtual network adapter.

---

## Features

### Modern Dark Glassmorphism UI
- **Deep Slate & Electric Cyan** frosted-glass interface with ambient glow
- **Sidebar Navigation** with quick actions (`New Download`, `Telegram Saved`), library filters (`All Downloads`, `Active & Queued`, `Completed`, `Needs Attention`), and live network count
- Live throughput chart, per-network speed breakdown, and block-grid progress visualization

### PC Shutdown Guard & Clean Exit
- **PC Shutdown Guard:** Built-in toggle in the sidebar that blocks Windows shutdown (`ShutdownBlockReasonCreate` / `query-session-end`) and system sleep (`powerSaveBlocker`) while downloads are actively running, so your large downloads never get interrupted mid-way
- **Clean Full Exit:** Closing the VeloxGet window shuts down the entire application cleanly with nothing left running in the background or system tray

### Multi-Network Parallel Downloads
- Combine multiple independent internet connections (e.g., home Wi-Fi + USB-tethered phone)
- OS-level socket binding (`IP_UNICAST_IF` on Windows via `koffi`, `SO_BINDTODEVICE` on Linux, source-address routing on macOS)
- Adaptive parallel chunking with shared queue and slow-chunk racing near completion
- Enable, disable, rename, or color-code networks even during an active download

### Supported Protocols & Sources
- **Direct HTTP / HTTPS:** Multi-stream range requests, auto-reconnect after sleep, and expired link replacement without losing progress
- **BitTorrent & Magnet Links:** File selection before/during download and peer distribution across selected networks (`webtorrent`)
- **Usenet NZB:** Parallel NNTP connections across networks with `yEnc` decoding and post-processing
- **Telegram Saved Messages:** Sign in with your Telegram account (phone or QR) and download large files from Saved Messages at full speed

### Bandwidth & Queue Controls
- Global and per-network speed limits
- One-click **Slow mode** for video calls and streaming
- Daily, weekly, or monthly data allowances
- Time-and-day download scheduler and concurrent download queue

### Browser Integration
- Manifest V3 extension (`extension/`) for Chrome and Firefox communicating over a local `127.0.0.1` bridge to capture downloads and pass authenticated session cookies

---

## How It Works

VeloxGet splits direct downloads into byte ranges and pulls chunks from a shared queue across your selected network adapters. Faster connections naturally pick up more chunks, and near the end of a file, idle streams race any slow remaining chunks. For torrents and Usenet, peer/NNTP connections are distributed across your selected interfaces.

> **Note:** Each network adapter must reach the internet through its own independent connection to add bandwidth. Wi-Fi and Ethernet plugged into the same router share one uplink.

---

## Build from Source

Requires **Node.js 22.13+** and **npm 9+**.

```bash
git clone https://github.com/itnafi1000-del/VeloxGet.git
cd VeloxGet
npm ci
npm run dev
```

| Command | Description |
| --- | --- |
| `npm run dev` | Run VeloxGet in development mode |
| `npm run typecheck` | Run TypeScript typechecks across all targets |
| `npm run build:unpack` | Build and create an unpacked app in `dist/` |
| `npm run build:win` | Build the Windows NSIS setup installer in `dist/` |
| `npm run build:mac` | Build macOS packages in `dist/` |
| `npm run build:linux` | Build Linux AppImage, `.deb`, `.rpm`, and `.tar.gz` |
| `npm run build:extension` | Build the Chrome/Firefox browser extension |
| `npm run test:e2e:smoke` | Run Playwright smoke tests |

---

## Acknowledgements & License

VeloxGet is built upon the open-source [Plexo](https://github.com/anmolkapil/plexo) download manager (MIT License).

Licensed under the [MIT License](LICENSE).
