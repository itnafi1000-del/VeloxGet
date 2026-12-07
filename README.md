<div align="center">
  <img src="build/icon.png" width="120" alt="VeloxGet Logo" />

  <h1>VeloxGet</h1>

  <p>
    <strong>FAST. SMART. EFFORTLESS. DOWNLOADS.</strong>
  </p>

  <p>
    An all-in-one, multi-network desktop download manager with a Modern Dark Glassmorphism UI.<br />
    Combine Wi-Fi, Ethernet, and USB tethering in parallel to download files, 4K videos, music, galleries, torrents, Usenet NZBs, cloud drives, and Telegram media at maximum speed.
  </p>

  <p>
    <a href="https://github.com/itnafi1000-del/VeloxGet/releases/latest">
      <img src="https://img.shields.io/github/v/release/itnafi1000-del/VeloxGet?style=for-the-badge&color=06d6f2&labelColor=0c172c" alt="Latest Release" />
    </a>
    <a href="https://github.com/itnafi1000-del/VeloxGet/releases">
      <img src="https://img.shields.io/github/downloads/itnafi1000-del/VeloxGet/total?style=for-the-badge&color=0284c7&labelColor=0c172c" alt="Total Downloads" />
    </a>
    <a href="#installation">
      <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-0c172c?style=for-the-badge&logo=windows&logoColor=06d6f2" alt="Platform" />
    </a>
    <a href="LICENSE">
      <img src="https://img.shields.io/github/license/itnafi1000-del/VeloxGet?style=for-the-badge&color=14b8a6&labelColor=0c172c" alt="MIT License" />
    </a>
  </p>

  <p>
    <a href="#key-features">Features</a> &bull;
    <a href="#supported-platforms--engines">Supported Platforms</a> &bull;
    <a href="#browser-extension">Browser Extension</a> &bull;
    <a href="#architecture">Architecture</a> &bull;
    <a href="#build-from-source">Build from Source</a>
  </p>
</div>

---

## Key Features

- **Modern Dark Glassmorphism Interface:** Deep Slate & Electric Cyan frosted-glass workspace with Sidebar navigation, live throughput charts, per-network speed breakdown, and a **Startup Splash Window** with live progress & feature highlights.
- **Multi-Network Speed Aggregation:** Combine Wi-Fi, Ethernet, and USB-tethered mobile connections simultaneously via OS-level socket binding (`IP_UNICAST_IF` on Windows, `SO_BINDTODEVICE` on Linux, source-address routing on macOS)—no VPN or virtual adapter required.
- **Built-in Browser Extension & Auto Link Scraper:** Manifest V3 extension bundled directly inside **Settings &rarr; Browser Extension** that automatically scrapes video, audio, gallery, and file links from any webpage and captures browser downloads with authenticated cookies.
- **PC Shutdown Guard:** Prevents Windows shutdown (`ShutdownBlockReasonCreate` / `query-session-end`) and system sleep (`powerSaveBlocker`) while downloads are running, toggleable directly from the sidebar.
- **In-App Completion Toast & Chime:** Instant glassmorphic notification toast with **Open file** and **Show in folder** actions as soon as any download finishes.
- **Clean Full Exit:** Closing the VeloxGet window terminates the app and all background child processes cleanly—nothing stays hidden in the tray.
- **Bandwidth & Queue Management:** Global and per-network speed caps, one-click **Slow mode**, daily/weekly/monthly data allowances, and time-of-day scheduling.

---

## Supported Platforms & Engines

VeloxGet unifies multiple high-performance download engines behind a single native interface:

| Category | Supported Sources & Formats | Capabilities |
| --- | --- | --- |
| **Video & Audio** | YouTube, Facebook, TikTok, X (Twitter), Vimeo, Twitch, Bilibili, Dailymotion | Up to 4K/1080p MP4 & MP3/M4A extraction with thumbnail & duration preview |
| **Music & Playlists** | Spotify (`open.spotify.com`), SoundCloud | Tracks, albums, and playlists with metadata |
| **Image Galleries** | Instagram (Posts, Reels, Profiles), Pinterest, Reddit, Imgur, Pixiv, DeviantArt, ArtStation | Bulk media & carousel downloading |
| **Direct HTTP / HTTPS** | Any direct file URL, Metalink (`.metalink` / `.meta4`) | Parallel range-chunking, slow-chunk racing, expired link replacement |
| **BitTorrent & Magnet** | `magnet:` links, `.torrent` files | Selective file picking, custom trackers, peer distribution across networks |
| **Live & Adaptive Streams** | `.m3u8` (HLS), `.mpd` (DASH) | Segment downloading and stream muxing |
| **Usenet NZB** | `.nzb` files | Multi-network NNTP connections, `yEnc` decoding, repair/unpack |
| **Cloud & Telegram** | `rclone://` remotes, Telegram Saved Messages | Cloud storage transfers and fast multi-DC Telegram downloads |

---

## Architecture

```mermaid
flowchart LR
    Ext["Browser Extension (Auto Link Scraper)"] -->|"127.0.0.1 Bridge"| UI["VeloxGet Glassmorphism UI (React 19 + Zustand)"]
    UI --> Probe["Unified Probe Router"]
    Probe -->|"HTTP / Range"| HTTP["Multi-Network HTTP Engine"]
    Probe -->|"magnet / .torrent"| Torrent["WebTorrent TCP Engine"]
    Probe -->|".nzb"| NZB["Usenet NNTP Engine"]
    Probe -->|"Telegram"| TG["MTProto Multi-DC Engine"]
    Probe -->|"Video / Music / Gallery / HLS / Cloud"| Smart["Headless Smart-Media Engine"]
```

---

## Installation

### Prebuilt Portable Package (Windows)
1. Download the latest `VeloxGet-*-win-x64.zip` from [**GitHub Releases**](https://github.com/itnafi1000-del/VeloxGet/releases/latest).
2. Extract the archive and run `VeloxGet.exe`.

> **Note:** Local builds are unsigned. If Windows SmartScreen prompts, click **More info &rarr; Run anyway**. On Windows 11 systems with **Smart App Control** enabled, unsigned executables require code signing or disabling Smart App Control in Windows Security.

---

## Browser Extension

VeloxGet includes a built-in Chrome, Edge, Brave, and Firefox extension for automatic page link scraping and download capture:

1. Open **VeloxGet** and go to **Settings &rarr; Browser Extension**.
2. Click **Copy Path & Open Chrome Extensions**.
3. Enable **Developer mode**, click **Load unpacked**, and paste (`Ctrl+V`) the copied path.

For Firefox, open `about:debugging` &rarr; **This Firefox** &rarr; **Load Temporary Add-on** and select `manifest.json` via **Open Firefox Folder**.

---

## Build from Source

Requires **Node.js 22.13+** and **npm 9+**.

```bash
git clone https://github.com/itnafi1000-del/VeloxGet.git
cd VeloxGet
npm ci
npm run build:extension
npm run dev
```

| Script | Description |
| --- | --- |
| `npm run dev` | Start VeloxGet in development mode with hot reload |
| `npm run typecheck` | Run TypeScript checks across main, renderer, e2e, and extension |
| `npm run lint` | Run ESLint across the codebase |
| `npm run build:extension` | Build Chrome & Firefox extensions into `extension/dist/` and `resources/extension/` |
| `npm run build:unpack` | Build and package unpacked desktop app into `dist/` |
| `npm run build:win` | Build Windows NSIS installer |
| `npm run build:mac` | Build macOS `.dmg` and `.zip` packages |
| `npm run build:linux` | Build Linux `AppImage`, `.deb`, `.rpm`, and `.tar.gz` |

---

## Acknowledgements & License

VeloxGet is built on top of the open-source [Plexo](https://github.com/anmolkapil/plexo) project (MIT License).

Licensed under the [**MIT License**](LICENSE).
