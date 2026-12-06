import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { basename, extname } from 'node:path'
import { URL } from 'node:url'
import { sanitizeEngineMessage } from '../../shared/errors'
import type {
  BrowserContext,
  MediaFormatOption,
  ProbeResult,
  SmartMediaCategory,
  SmartMediaEngine,
  SmartMediaProbeResult
} from '../../shared/types'
import { ensureEngine, runHidden } from '../engines/engineRegistry'
import { parseLuxMetadataJson, parseYtDlpMetadataJson } from '../engines/parsers'
import { testKnobs } from '../testKnobs'
import { requestHeaders } from './browserContext'
import { parseContentDispositionFilename } from './contentDisposition'
import { describeNzb, downloadNzbFile, indexerError, readNzbFile, sniffXml } from './nzb/nzbFile'
import { USENET_OFF, usenetEnabled } from './nzb/usenetServer'
import { normalizeEtag } from './fileVersion'
import { classifyContentTypeRoute, classifyUrlRoute, validateSmartMediaUrl } from './probeRouter'
import {
  describeTorrent,
  downloadTorrentFile,
  fetchMagnetMetadata,
  readTorrentFile
} from './torrent/metadata'

const MAX_REDIRECTS = 5
// A server that accepts the connection and never answers would otherwise hang the probe — and
// the link field's "Checking…" — forever. Same budget as a stalled chunk, for the whole probe:
// redirects included, so a chain of slow hops can't stretch it.
const PROBE_TIMEOUT_MS = testKnobs.stallTimeoutMs
const NO_RESPONSE = 'The server did not respond — check the link and try again'
/** The last byte the probe asks for. Not 0 or 1: some file hosts answer a range that ends there
 * with the whole file while serving every real chunk as asked (#101). */
const PROBE_RANGE_END = 1023

type Headers = Record<string, string | string[] | undefined>

function headerValue(headers: Headers, name: string): string | undefined {
  const value = headers[name]
  return Array.isArray(value) ? value[0] : value
}

interface ProbeResponse {
  statusCode: number
  headers: Headers
}

/** GET with a small range: cheaper than fetching the body, and unlike HEAD it also tells us (via
 * the 206 status) whether range requests actually work. Not 1 byte: some file hosts answer a range
 * that ends at byte 0 or 1 with the whole file, while serving every real chunk as asked (#101).
 * `ranged: false` sends a plain GET instead; the body is still dropped once the headers arrive. */
function requestFirstBytes(
  url: URL,
  deadline: number,
  browser: BrowserContext | undefined,
  ranged: boolean,
  range = `bytes=0-${PROBE_RANGE_END}`
): Promise<ProbeResponse> {
  return new Promise((resolve, reject) => {
    const requester = url.protocol === 'https:' ? httpsRequest : httpRequest
    const req = requester(
      {
        method: 'GET',
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        headers: ranged
          ? { ...requestHeaders(url, browser), Range: range }
          : requestHeaders(url, browser)
      },
      (res) => {
        clearTimeout(timer)
        res.destroy()
        resolve({ statusCode: res.statusCode ?? 0, headers: res.headers as Headers })
      }
    )
    const timer = setTimeout(
      () => req.destroy(new Error(NO_RESPONSE)),
      Math.max(0, deadline - Date.now())
    )
    req.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    req.end()
  })
}

function fileNameFromHeaders(headers: Headers, url: URL): string {
  const disposition = headerValue(headers, 'content-disposition')
  if (disposition) {
    const parsed = parseContentDispositionFilename(disposition)
    if (parsed) return parsed
  }
  // Only the last segment is decoded: a malformed %-escape in a folder doesn't keep the file's
  // name escaped, and an escaped slash stays part of the name.
  let base = url.pathname.split('/').filter(Boolean).pop()
  try {
    if (base) base = decodeURIComponent(base)
  } catch {
    // A malformed %-escape: the raw name still names the file well enough.
  }
  return base && base.length > 0 ? base : 'download'
}

async function requestFollowingRedirects(
  rawUrl: string,
  browser: BrowserContext | undefined
): Promise<{ current: URL; response: ProbeResponse | null }> {
  let current = new URL(rawUrl)
  let response: ProbeResponse | null = null
  const deadline = Date.now() + PROBE_TIMEOUT_MS

  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    let ranged = true
    response = await requestFirstBytes(current, deadline, browser, ranged)
    // Some servers refuse any Range request with 403 while serving the same URL in full (#131).
    // Ask once more without one: if that works, the file downloads as one stream from byte zero,
    // which sends no Range either — the same as on a server without range support.
    if (response.statusCode === 403 && ranged) {
      ranged = false
      response = await requestFirstBytes(current, deadline, browser, ranged)
    }
    if (response.statusCode >= 300 && response.statusCode < 400) {
      const location = headerValue(response.headers, 'location')
      if (!location) break
      if (redirect === MAX_REDIRECTS) {
        throw new Error('Too many redirects while checking the link')
      }
      current = new URL(location, current)
      continue
    }
    break
  }

  return { current, response }
}

/** Whether the server labels each byte range with an ETag of its own (pCloud does, #156): then
 * no chunk's ETag ever matches the probe's, and every one would be taken for a changed file.
 * The first range asked again keeps its ETag while the next range gets another. A load balancer
 * alternating labels per request changes it on the repeat instead, and keeps its ETag checked. */
async function etagIsPerRange(
  url: URL,
  browser: BrowserContext | undefined,
  first: ProbeResponse
): Promise<boolean> {
  const etag = headerValue(first.headers, 'etag')
  const total = /\/(\d+)$/.exec(headerValue(first.headers, 'content-range') ?? '')?.[1]
  if (first.statusCode !== 206 || !etag || !total || Number(total) <= 2048) return false
  const deadline = Date.now() + PROBE_TIMEOUT_MS
  try {
    const again = await requestFirstBytes(url, deadline, browser, true)
    const next = await requestFirstBytes(url, deadline, browser, true, 'bytes=1024-2047')
    const etagOf = (r: ProbeResponse): string => normalizeEtag(headerValue(r.headers, 'etag') ?? '')
    return (
      again.statusCode === 206 &&
      next.statusCode === 206 &&
      etagOf(again) === normalizeEtag(etag) &&
      etagOf(next) !== '' &&
      etagOf(next) !== normalizeEtag(etag)
    )
  } catch {
    return false
  }
}

/** A link the server says is a torrent, or that is named like one. */
function isTorrentLink(headers: Headers, url: URL): boolean {
  const contentType = headerValue(headers, 'content-type') ?? ''
  return /^application\/x-bittorrent\b/i.test(contentType) || /\.torrent$/i.test(url.pathname)
}

/** A link the server says is an NZB, or that is named like one. Indexers serve them from API
 * links that say nothing in their path, so the type is what usually tells. */
function isNzbLink(headers: Headers, url: URL, fileName: string): boolean {
  const contentType = headerValue(headers, 'content-type') ?? ''
  return (
    /^application\/x-nzb\b/i.test(contentType) ||
    /\.nzb$/i.test(url.pathname) ||
    /\.nzb$/i.test(fileName)
  )
}

const MAX_THUMBNAIL_BYTES = 512 * 1024
const THUMBNAIL_TIMEOUT_MS = 3_000
const VIDEO_PROBE_TIMEOUT_MS = 30_000

function sanitizeProbeTitle(raw: string, fallback = 'Media Download'): string {
  const cleaned = raw
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\p{Cc}/gu, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '')
  if (!cleaned) return fallback
  return cleaned.length > 180 ? cleaned.slice(0, 180).trim() : cleaned
}

function extractJsonPayload(stdout: string): string {
  const trimmed = stdout.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return trimmed
  const lines = trimmed.split(/\r?\n/).reverse()
  for (const line of lines) {
    const candidate = line.trim()
    if (candidate.startsWith('{') || candidate.startsWith('[')) return candidate
  }
  return trimmed
}

async function fetchThumbnailDataUrl(thumbnailUrl: string | undefined): Promise<string | undefined> {
  if (!thumbnailUrl) return undefined
  if (thumbnailUrl.startsWith('data:image/')) return thumbnailUrl

  let parsed: URL
  try {
    parsed = new URL(thumbnailUrl)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'https:') return undefined

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), THUMBNAIL_TIMEOUT_MS)
  try {
    const response = await fetch(parsed.toString(), {
      redirect: 'follow',
      signal: controller.signal
    })
    if (!response.ok || !response.body) return undefined

    const rawMime = (response.headers.get('content-type') ?? '').split(';', 1)[0]?.trim().toLowerCase()
    if (rawMime && !rawMime.startsWith('image/')) return undefined
    const mime = rawMime && rawMime.startsWith('image/') ? rawMime : 'image/jpeg'

    const contentLength = Number(response.headers.get('content-length') ?? NaN)
    if (Number.isFinite(contentLength) && contentLength > MAX_THUMBNAIL_BYTES) return undefined

    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > MAX_THUMBNAIL_BYTES) {
        await reader.cancel().catch(() => undefined)
        return undefined
      }
      chunks.push(value)
    }
    if (total === 0) return undefined
    return `data:${mime};base64,${Buffer.concat(chunks).toString('base64')}`
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

function deriveTitleFromUrl(rawUrl: string, engine: SmartMediaEngine): string {
  if (engine === 'cloud') {
    const withoutScheme = rawUrl.replace(/^rclone:\/\//i, '').replace(/\/+$/, '')
    const colonIdx = withoutScheme.indexOf(':')
    const remotePath = colonIdx >= 0 ? withoutScheme.slice(colonIdx + 1) : withoutScheme
    const leaf = remotePath.split('/').filter(Boolean).pop()
    if (leaf) return sanitizeProbeTitle(leaf, 'Cloud Transfer')
    const remoteName = colonIdx >= 0 ? withoutScheme.slice(0, colonIdx) : withoutScheme
    return sanitizeProbeTitle(remoteName || 'Cloud Transfer', 'Cloud Transfer')
  }

  let parsed: URL | null = null
  try {
    parsed = new URL(rawUrl)
  } catch {
    parsed = null
  }

  if (!parsed) {
    const base = basename(rawUrl, extname(rawUrl))
    return sanitizeProbeTitle(base, 'Media Download')
  }

  const segments = parsed.pathname.split('/').filter(Boolean)
  if (engine === 'music') {
    const kind = segments[0]?.toLowerCase()
    if (kind === 'track') return 'Spotify Track'
    if (kind === 'album') return 'Spotify Album'
    if (kind === 'playlist') return 'Spotify Playlist'
    if (kind === 'episode') return 'Spotify Episode'
    return 'Spotify Audio'
  }

  const lastSeg = segments[segments.length - 1]
  let decoded = lastSeg ?? ''
  try {
    if (decoded) decoded = decodeURIComponent(decoded)
  } catch {
    // Keep raw segment if percent-encoding is malformed.
  }

  if (engine === 'hls') {
    const stripped = decoded.replace(/\.(?:m3u8|mpd)$/i, '')
    return sanitizeProbeTitle(stripped || parsed.hostname, 'Live Stream')
  }

  if (engine === 'aria2') {
    const stripped = decoded.replace(/\.(?:metalink|meta4)$/i, '')
    return sanitizeProbeTitle(stripped || parsed.hostname, 'Metalink Download')
  }

  if (engine === 'gallery') {
    const hostLabel = parsed.hostname.replace(/^www\./i, '').split('.')[0] ?? 'Media'
    const capitalizedHost = hostLabel.charAt(0).toUpperCase() + hostLabel.slice(1)
    if (decoded && !/^(?:p|reel|reels|tv|comments|gallery|a)$/i.test(decoded)) {
      return sanitizeProbeTitle(`${capitalizedHost} - ${decoded}`, `${capitalizedHost} Gallery`)
    }
    return sanitizeProbeTitle(`${capitalizedHost} Gallery`, 'Media Gallery')
  }

  return sanitizeProbeTitle(decoded || parsed.hostname, 'Media Download')
}

async function probeSmartMedia(
  rawUrl: string,
  engine: SmartMediaEngine,
  category: SmartMediaCategory,
  requestedUrl = rawUrl,
  detectedContentType: string | null = null
): Promise<SmartMediaProbeResult> {
  rawUrl = validateSmartMediaUrl(engine, rawUrl)
  if (engine === 'video') {
    let metadata: ReturnType<typeof parseYtDlpMetadataJson> | undefined
    let primaryError: unknown

    try {
      const ytDlpPath = await ensureEngine('yt-dlp')
      const parsedYtUrl = (() => {
        try {
          return new URL(rawUrl)
        } catch {
          return null
        }
      })()
      const isWatchWithMix = Boolean(parsedYtUrl?.searchParams.get('v'))
      const baseArgs = [
        '--dump-single-json',
        '--no-download',
        ...(isWatchWithMix ? ['--no-playlist'] : ['--flat-playlist', '--playlist-items', '1:50']),
        '--js-runtimes',
        'node'
      ]
      let result
      try {
        result = await runHidden(ytDlpPath, [...baseArgs, '--', rawUrl], {
          timeoutMs: VIDEO_PROBE_TIMEOUT_MS
        })
      } catch (ytErr) {
        const ytMsg = ytErr instanceof Error ? ytErr.message : String(ytErr)
        if (/certificate|ssl/i.test(ytMsg)) {
          result = await runHidden(
            ytDlpPath,
            ['--no-check-certificates', ...baseArgs, '--', rawUrl],
            { timeoutMs: VIDEO_PROBE_TIMEOUT_MS }
          )
        } else {
          throw ytErr
        }
      }
      metadata = parseYtDlpMetadataJson(extractJsonPayload(result.stdout))
    } catch (err) {
      primaryError = err
      try {
        const luxPath = await ensureEngine('lux')
        const result = await runHidden(luxPath, ['-i', '-j', '--', rawUrl], {
          timeoutMs: 15_000
        })
        metadata = parseLuxMetadataJson(extractJsonPayload(result.stdout))
      } catch (luxErr) {
        const msg =
          primaryError instanceof Error
            ? primaryError.message
            : luxErr instanceof Error
              ? luxErr.message
              : String(primaryError ?? luxErr)
        throw new Error(sanitizeEngineMessage(msg))
      }
    }

    const effectiveCategory: SmartMediaCategory =
      category === 'audio' ? 'audio' : metadata.category
    const audioFormat = metadata.formats.find((fmt) => fmt.mediaKind === 'audio')
    const primaryFormat =
      effectiveCategory === 'audio' && audioFormat ? audioFormat : metadata.formats[0]
    const cleanTitle = sanitizeProbeTitle(metadata.title, 'Media Download')
    const suggestedFileName =
      effectiveCategory === 'audio' && primaryFormat
        ? `${cleanTitle}.${primaryFormat.ext}`
        : metadata.suggestedFileName
    const thumbnailUrl = await fetchThumbnailDataUrl(metadata.thumbnailUrl)

    return {
      ...metadata,
      kind: 'smart-media',
      category: effectiveCategory,
      engine: 'video',
      title: cleanTitle,
      thumbnailUrl,
      suggestedFileName,
      totalBytes: primaryFormat?.estimatedBytes ?? metadata.totalBytes,
      contentType: effectiveCategory === 'audio' ? 'audio/mpeg' : metadata.contentType,
      requestedUrl,
      finalUrl: rawUrl,
      supportsRanges: false,
      etag: null,
      lastModified: null
    }
  }

  const title = deriveTitleFromUrl(rawUrl, engine)
  let formats: MediaFormatOption[]
  let suggestedFileName = title
  let contentType = detectedContentType

  if (engine === 'music') {
    formats = [
      {
        id: 'mp3-320',
        label: 'Audio Only (MP3)',
        mediaKind: 'audio',
        ext: 'mp3',
        estimatedBytes: null
      },
      {
        id: 'm4a-best',
        label: 'Audio Only (M4A)',
        mediaKind: 'audio',
        ext: 'm4a',
        estimatedBytes: null
      }
    ]
    suggestedFileName = `${title}.mp3`
    contentType = contentType ?? 'audio/mpeg'
  } else if (engine === 'hls') {
    formats = [
      {
        id: 'mp4-best',
        label: 'Video (MP4)',
        mediaKind: 'video',
        ext: 'mp4',
        estimatedBytes: null
      }
    ]
    suggestedFileName = `${title}.mp4`
    contentType = contentType ?? 'video/mp4'
  } else {
    formats = [
      {
        id: 'original',
        label: 'Original Quality',
        mediaKind: 'video',
        ext: 'bin',
        estimatedBytes: null
      }
    ]
    suggestedFileName = title
  }

  return {
    kind: 'smart-media',
    category,
    engine,
    title,
    formats,
    requestedUrl,
    finalUrl: rawUrl,
    supportsRanges: false,
    totalBytes: null,
    suggestedFileName,
    contentType,
    etag: null,
    lastModified: null
  }
}

/** What a link would download: a file over HTTP(S), a torrent — a magnet link, a link to a
 * .torrent, or the path of a .torrent on this computer (opened or dropped on the window) — an
 * NZB, by link or path, or smart media (video, audio, gallery, stream, cloud). `browser`: what
 * the browser it came from sends with it (see BrowserContext). */
export async function probeUrl(rawUrl: string, browser?: BrowserContext): Promise<ProbeResult> {
  const initialRoute = classifyUrlRoute(rawUrl)
  if (initialRoute.kind === 'torrent-magnet') {
    return describeTorrent(await fetchMagnetMetadata(rawUrl), rawUrl)
  }
  if (initialRoute.kind === 'torrent-file') {
    return describeTorrent(await readTorrentFile(rawUrl), rawUrl)
  }
  if (initialRoute.kind === 'nzb-file') {
    if (!(await usenetEnabled())) throw new Error(USENET_OFF)
    return describeNzb(await readNzbFile(rawUrl), rawUrl, basename(rawUrl))
  }
  if (initialRoute.kind === 'smart-media') {
    return await probeSmartMedia(rawUrl, initialRoute.engine, initialRoute.category)
  }

  const { current, response } = await requestFollowingRedirects(rawUrl, browser)

  // An empty file can't satisfy a request for its first bytes: the server answers 416 and gives
  // the size as `bytes */0`. That's a valid, empty download, not an error.
  if (
    response?.statusCode === 416 &&
    /^\s*bytes\s+\*\/0\s*$/i.test(headerValue(response.headers, 'content-range') ?? '')
  ) {
    return {
      kind: 'http',
      requestedUrl: rawUrl,
      finalUrl: current.toString(),
      supportsRanges: false,
      totalBytes: 0,
      suggestedFileName: fileNameFromHeaders(response.headers, current),
      contentType: headerValue(response.headers, 'content-type') ?? null,
      etag: headerValue(response.headers, 'etag') ?? null,
      lastModified: headerValue(response.headers, 'last-modified') ?? null
    }
  }

  // A redirect still standing here had no Location to follow: it isn't the file.
  if (!response || response.statusCode === 0 || response.statusCode >= 300) {
    throw new Error(`Server responded with status ${response?.statusCode || 'unknown'}`)
  }

  if (isTorrentLink(response.headers, current)) {
    const finalUrl = current.toString()
    const torrentFile = await downloadTorrentFile(
      finalUrl,
      PROBE_TIMEOUT_MS,
      requestHeaders(current, browser)
    )
    return describeTorrent(torrentFile, finalUrl)
  }

  const suggestedFileName = fileNameFromHeaders(response.headers, current)
  // Off, an NZB is a file like any other: for another newsreader to take.
  if (isNzbLink(response.headers, current, suggestedFileName) && (await usenetEnabled())) {
    const finalUrl = current.toString()
    const nzbFile = await downloadNzbFile(
      finalUrl,
      PROBE_TIMEOUT_MS,
      requestHeaders(current, browser)
    )
    return describeNzb(nzbFile, finalUrl, suggestedFileName)
  }
  // An indexer's API answers in XML either way: an NZB it doesn't label as one, or an error (a
  // wrong API key, its daily limit reached) where the NZB would be. Its start tells which.
  const responseContentType = headerValue(response.headers, 'content-type') ?? null
  if (/xml/i.test(responseContentType ?? '')) {
    const finalUrl = current.toString()
    const headers = requestHeaders(current, browser)
    const start = await sniffXml(finalUrl, PROBE_TIMEOUT_MS, headers)
    const refusal = indexerError(start)
    if (refusal) throw new Error(refusal)
    if (/<(?:[\w-]+:)?nzb\b/i.test(start) && (await usenetEnabled())) {
      const nzbFile = await downloadNzbFile(finalUrl, PROBE_TIMEOUT_MS, headers)
      return describeNzb(nzbFile, finalUrl, suggestedFileName)
    }
  }

  const contentRoute = classifyContentTypeRoute(current, responseContentType)
  if (contentRoute?.kind === 'smart-media') {
    return await probeSmartMedia(
      current.toString(),
      contentRoute.engine,
      contentRoute.category,
      rawUrl,
      responseContentType
    )
  }

  const contentRange = headerValue(response.headers, 'content-range')
  // A server that supports range requests must answer our range GET with 206 Partial Content.
  // If it returned 200 OK, it ignored the Range header and sent the whole file — even if its headers
  // statically claim `Accept-Ranges: bytes`.
  //
  // A 206 is only a promise if it sends us the bytes we asked for. Most say so in Content-Range,
  // but some hosts (Cloudflare-fronted file hosts among them) put the end of the *file* there
  // while setting Content-Length to the range they actually send. Trust whichever says the body
  // is bounded, so those keep their parallel streams instead of falling back to one.
  const served = /^bytes\s+(\d+)-(\d+)\//i.exec(contentRange ?? '')
  const contentLength = Number(headerValue(response.headers, 'content-length') ?? NaN)
  const servesOnlyProbe =
    served !== null &&
    Number(served[1]) === 0 &&
    (Number(served[2]) <= PROBE_RANGE_END || contentLength === PROBE_RANGE_END + 1)
  const supportsRanges = response.statusCode === 206 && servesOnlyProbe

  let totalBytes: number | null = null
  if (contentRange) {
    const match = /\/(\d+)$/.exec(contentRange)
    if (match) totalBytes = Number(match[1])
  }
  if (totalBytes === null && response.statusCode === 200) {
    // Only trust Content-Length on a full (200) response — on a 206 it
    // describes the bytes we asked for, not the whole file.
    const contentLength = headerValue(response.headers, 'content-length')
    if (contentLength) totalBytes = Number(contentLength)
  }

  const perRange = supportsRanges ? await etagIsPerRange(current, browser, response) : false

  return {
    kind: 'http',
    requestedUrl: rawUrl,
    finalUrl: current.toString(),
    supportsRanges,
    totalBytes,
    suggestedFileName,
    contentType: headerValue(response.headers, 'content-type') ?? null,
    etag: perRange ? null : (headerValue(response.headers, 'etag') ?? null),
    lastModified: headerValue(response.headers, 'last-modified') ?? null
  }
}
