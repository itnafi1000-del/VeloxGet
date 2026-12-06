import { isAbsolute } from 'node:path'
import type { SmartMediaCategory, SmartMediaEngine } from '../../shared/types.ts'

export type ProbeRoute =
  | { kind: 'torrent-magnet' }
  | { kind: 'torrent-file' }
  | { kind: 'nzb-file' }
  | { kind: 'smart-media'; engine: SmartMediaEngine; category: SmartMediaCategory }
  | { kind: 'http-inspect' }

const VIDEO_DOMAINS = [
  'youtube.com',
  'youtu.be',
  'facebook.com',
  'fb.watch',
  'tiktok.com',
  'x.com',
  'twitter.com',
  'vimeo.com',
  'twitch.tv',
  'dailymotion.com',
  'bilibili.com'
] as const

const GALLERY_DOMAINS = ['pixiv.net', 'deviantart.com', 'artstation.com', 'pin.it'] as const

function hostMatches(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`)
}

function isPinterestHost(hostname: string): boolean {
  return /^(?:[a-z0-9-]+\.)*pinterest\.[a-z]{2,}(?:\.[a-z]{2,})?$/i.test(hostname)
}

export function classifyUrlRoute(rawUrl: string): ProbeRoute {
  const trimmed = rawUrl.trim()
  if (/^magnet:/i.test(trimmed)) return { kind: 'torrent-magnet' }

  if (isAbsolute(trimmed)) {
    if (/\.torrent$/i.test(trimmed)) return { kind: 'torrent-file' }
    if (/\.nzb$/i.test(trimmed)) return { kind: 'nzb-file' }
    if (/\.(?:metalink|meta4)$/i.test(trimmed)) {
      return { kind: 'smart-media', engine: 'aria2', category: 'stream' }
    }
  }

  if (/^rclone:\/\//i.test(trimmed)) {
    return { kind: 'smart-media', engine: 'cloud', category: 'cloud' }
  }

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return { kind: 'http-inspect' }
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { kind: 'http-inspect' }
  }

  const host = url.hostname.toLowerCase()
  const path = url.pathname

  if (hostMatches(host, 'open.spotify.com')) {
    return { kind: 'smart-media', engine: 'music', category: 'audio' }
  }

  if (hostMatches(host, 'soundcloud.com')) {
    return { kind: 'smart-media', engine: 'video', category: 'audio' }
  }

  if (/\.(?:m3u8|mpd)$/i.test(path)) {
    return { kind: 'smart-media', engine: 'hls', category: 'stream' }
  }

  if (/\.(?:metalink|meta4)$/i.test(path)) {
    return { kind: 'smart-media', engine: 'aria2', category: 'stream' }
  }

  if (hostMatches(host, 'instagram.com')) {
    if (/^\/(?:reel|reels|tv)(?:\/|$)/i.test(path)) {
      return { kind: 'smart-media', engine: 'video', category: 'video' }
    }
    return { kind: 'smart-media', engine: 'gallery', category: 'gallery' }
  }

  if (VIDEO_DOMAINS.some((domain) => hostMatches(host, domain))) {
    return { kind: 'smart-media', engine: 'video', category: 'video' }
  }

  if (isPinterestHost(host) || GALLERY_DOMAINS.some((domain) => hostMatches(host, domain))) {
    return { kind: 'smart-media', engine: 'gallery', category: 'gallery' }
  }

  if (hostMatches(host, 'reddit.com') && /^\/r\/[^/]+\/comments\/[^/]+/i.test(path)) {
    return { kind: 'smart-media', engine: 'gallery', category: 'gallery' }
  }

  if (hostMatches(host, 'imgur.com') && /^\/(?:a|gallery)\/[^/]+/i.test(path)) {
    return { kind: 'smart-media', engine: 'gallery', category: 'gallery' }
  }

  return { kind: 'http-inspect' }
}

export function classifyContentTypeRoute(
  _finalUrl: URL,
  contentType: string | null
): ProbeRoute | null {
  if (!contentType) return null
  const mime = contentType.split(';', 1)[0]?.trim().toLowerCase()
  if (!mime) return null

  if (
    mime === 'application/vnd.apple.mpegurl' ||
    mime === 'application/x-mpegurl' ||
    mime === 'application/dash+xml'
  ) {
    return { kind: 'smart-media', engine: 'hls', category: 'stream' }
  }

  if (mime === 'application/metalink4+xml' || mime === 'application/metalink+xml') {
    return { kind: 'smart-media', engine: 'aria2', category: 'stream' }
  }

  return null
}

export function validateSmartMediaUrl(engine: SmartMediaEngine, rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.startsWith('-')) {
    throw new Error('That doesn’t look like a valid media link.')
  }

  if (engine === 'cloud') {
    if (!/^rclone:\/\//i.test(trimmed)) {
      throw new Error('VeloxGet could not parse this cloud remote path.')
    }
    const withoutScheme = trimmed.replace(/^rclone:\/\//i, '')
    const colonIdx = withoutScheme.indexOf(':')
    const remoteName = colonIdx > 0 ? withoutScheme.slice(0, colonIdx).trim() : ''
    if (!remoteName || remoteName.startsWith('-') || /\s/.test(remoteName)) {
      throw new Error('VeloxGet could not identify the cloud remote name.')
    }
    return trimmed
  }

  if (engine === 'aria2' && isAbsolute(trimmed) && /\.(?:metalink|meta4)$/i.test(trimmed)) {
    return trimmed
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('That doesn’t look like a valid media link.')
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('That doesn’t look like a valid media link.')
  }

  return trimmed
}
