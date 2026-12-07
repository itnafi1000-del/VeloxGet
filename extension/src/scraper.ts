export type ScrapedKind = 'media' | 'file' | 'torrent'

export interface ScrapedLink {
  url: string
  label: string
  kind: ScrapedKind
  tag: string
}

/** Runs inside the active browser tab via chrome.scripting.executeScript (must be self-contained). */
function collectLinksInPage(): Array<{ url: string; label: string; kind: 'media' | 'file' | 'torrent'; tag: string }> {
  const results: Array<{ url: string; label: string; kind: 'media' | 'file' | 'torrent'; tag: string }> = []
  const seen = new Set<string>()

  const add = (rawUrl: string | null | undefined, label: string, kind: 'media' | 'file' | 'torrent', tag: string): void => {
    if (!rawUrl) return
    const trimmed = rawUrl.trim()
    if (!trimmed || trimmed.startsWith('javascript:') || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
      return
    }
    let resolved = trimmed
    if (!/^magnet:/i.test(trimmed)) {
      try {
        resolved = new URL(trimmed, location.href).toString()
      } catch {
        return
      }
      if (!/^https?:/i.test(resolved)) return
    }
    if (seen.has(resolved)) return
    seen.add(resolved)
    const cleanLabel = (label || resolved).replace(/\s+/g, ' ').trim().slice(0, 90)
    results.push({ url: resolved, label: cleanLabel, kind, tag })
  }

  const MEDIA_HOSTS = [
    'youtube.com',
    'youtu.be',
    'facebook.com',
    'fb.watch',
    'tiktok.com',
    'instagram.com',
    'open.spotify.com',
    'x.com',
    'twitter.com',
    'vimeo.com',
    'twitch.tv',
    'soundcloud.com',
    'bilibili.com',
    'pinterest.com',
    'reddit.com'
  ]
  const host = location.hostname.toLowerCase()
  if (MEDIA_HOSTS.some((d) => host === d || host.endsWith('.' + d))) {
    add(location.href, document.title || location.href, 'media', 'PAGE')
  }

  // OpenGraph / meta media tags (og:video, og:audio)
  document.querySelectorAll('meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"], meta[property="og:audio"]').forEach((meta) => {
    const content = meta.getAttribute('content')
    if (content && /^https?:/i.test(content)) {
      add(content, document.title || 'Page Media', 'media', 'META')
    }
  })

  // Embedded video/audio elements
  document.querySelectorAll('video, audio, video source, audio source').forEach((el) => {
    const mediaEl = el as HTMLMediaElement | HTMLSourceElement
    const src = ('currentSrc' in mediaEl && mediaEl.currentSrc) || mediaEl.getAttribute('src')
    if (src) {
      const extMatch = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(src)
      add(src, document.title || src.split('/').pop() || 'Embedded Media', 'media', (extMatch?.[1] || 'MEDIA').toUpperCase())
    }
  })

  // Downloadable anchor links
  const FILE_EXT = /\.(zip|rar|7z|tar|gz|xz|exe|msi|iso|dmg|deb|rpm|apk|pdf|mp4|mkv|webm|mov|avi|mp3|m4a|flac|wav|ogg|m3u8|mpd|metalink|meta4)(?:[?#]|$)/i
  const TORRENT_EXT = /\.(torrent|nzb)(?:[?#]|$)/i

  document.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href')
    if (!href) return
    if (/^magnet:/i.test(href)) {
      const dnMatch = /[?&]dn=([^&]+)/i.exec(href)
      const dn = dnMatch ? decodeURIComponent(dnMatch[1].replace(/\+/g, ' ')) : 'Magnet Link'
      add(href, a.textContent?.trim() || dn, 'torrent', 'MAGNET')
      return
    }
    let parsedHref: URL
    try {
      parsedHref = new URL(href, location.href)
    } catch {
      return
    }
    const pathname = parsedHref.pathname
    const linkHost = parsedHref.hostname.toLowerCase()
    if (TORRENT_EXT.test(pathname)) {
      const ext = TORRENT_EXT.exec(pathname)?.[1]?.toUpperCase() || 'TORRENT'
      const fallback = pathname.split('/').pop() || 'Torrent File'
      add(href, a.textContent?.trim() || fallback, 'torrent', ext)
      return
    }
    if (FILE_EXT.test(pathname) || a.hasAttribute('download')) {
      const ext = FILE_EXT.exec(pathname)?.[1]?.toUpperCase() || 'FILE'
      const fallback = pathname.split('/').pop() || 'Download'
      const isMediaExt = /^(MP4|MKV|WEBM|MOV|AVI|MP3|M4A|FLAC|WAV|OGG|M3U8|MPD)$/i.test(ext)
      add(href, a.textContent?.trim() || fallback, isMediaExt ? 'media' : 'file', ext)
      return
    }
    if (
      (linkHost === 'youtu.be' && pathname.length > 1) ||
      ((linkHost === 'youtube.com' || linkHost.endsWith('.youtube.com')) && /^\/(?:watch|shorts|playlist)/i.test(pathname)) ||
      ((linkHost === 'tiktok.com' || linkHost.endsWith('.tiktok.com')) && /\/video\//i.test(pathname)) ||
      ((linkHost === 'instagram.com' || linkHost.endsWith('.instagram.com')) && /^\/(?:p|reel|reels|tv)\//i.test(pathname)) ||
      (linkHost === 'open.spotify.com' && /^\/(?:track|album|playlist|episode)\//i.test(pathname)) ||
      ((linkHost === 'facebook.com' || linkHost.endsWith('.facebook.com') || linkHost === 'fb.watch') && /\/(?:watch|reel|videos)\b/i.test(pathname))
    ) {
      const platform = linkHost.replace(/^www\./, '').split('.')[0].toUpperCase()
      add(href, a.textContent?.trim() || parsedHref.toString(), 'media', platform)
    }
  })

  return results.slice(0, 80)
}

/** Scrapes the given browser tab for downloadable links and media streams. */
export async function scrapeTabLinks(tabId: number): Promise<ScrapedLink[]> {
  const scripting = (globalThis as { chrome?: typeof chrome }).chrome?.scripting
  if (!scripting?.executeScript) return []
  try {
    const injected = await scripting.executeScript({
      target: { tabId },
      func: collectLinksInPage
    })
    const first = injected?.[0]?.result
    return Array.isArray(first) ? (first as ScrapedLink[]) : []
  } catch {
    return []
  }
}
