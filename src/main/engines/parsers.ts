import type {
  MediaFormatOption,
  SmartMediaPhase,
  SmartMediaProbeResult
} from '../../shared/types.ts'

export interface ParsedEngineProgress {
  bytesDownloaded?: number
  totalBytes?: number
  speedBytesPerSec?: number
  etaSeconds?: number
  percent?: number
  phase?: SmartMediaPhase
  currentItem?: number
  totalItems?: number
  outputFilePath?: string
}

export type ParsedMediaMetadata = Omit<
  SmartMediaProbeResult,
  'requestedUrl' | 'finalUrl' | 'supportsRanges' | 'etag' | 'lastModified'
>

const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g')

function stripAnsi(line: string): string {
  return line.replace(ANSI_ESCAPE, '').trim()
}

function safeNonNegativeNumber(raw: unknown): number | undefined {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? raw : undefined
  }
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed === 'NA' || trimmed === 'N/A' || trimmed === 'None') return undefined
  const num = Number(trimmed)
  return Number.isFinite(num) && num >= 0 ? num : undefined
}

function safePositiveInt(raw: unknown): number | undefined {
  const num = safeNonNegativeNumber(raw)
  if (num === undefined) return undefined
  const int = Math.floor(num)
  return int >= 1 ? int : undefined
}

function parseSizeToken(valueStr: string, unitStr: string): number | undefined {
  const value = Number(valueStr)
  if (!Number.isFinite(value) || value < 0) return undefined
  const unit = unitStr.toLowerCase()
  const multiplierMap: Record<string, number> = {
    b: 1,
    k: 1000,
    kb: 1000,
    kib: 1024,
    m: 1000 ** 2,
    mb: 1000 ** 2,
    mib: 1024 ** 2,
    g: 1000 ** 3,
    gb: 1000 ** 3,
    gib: 1024 ** 3,
    t: 1000 ** 4,
    tb: 1000 ** 4,
    tib: 1024 ** 4
  }
  const mult = multiplierMap[unit]
  return mult ? Math.round(value * mult) : undefined
}

function parseEta(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (!trimmed || trimmed === 'Unknown' || trimmed === 'NA') return undefined

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.round(Number(trimmed))
  }

  // Colon format: HH:MM:SS or MM:SS
  const colonParts = trimmed.split(':')
  if ((colonParts.length === 2 || colonParts.length === 3) && colonParts.every((p) => /^\d+$/.test(p))) {
    const nums = colonParts.map((p) => Number(p))
    if (nums.length === 2) return nums[0] * 60 + nums[1]
    return nums[0] * 3600 + nums[1] * 60 + nums[2]
  }

  // Unit format: 1h2m3s, 00m08s, 8s
  const unitMatch = /^(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+(?:\.\d+)?)s)?$/i.exec(trimmed)
  if (unitMatch && (unitMatch[1] || unitMatch[2] || unitMatch[3])) {
    const h = Number(unitMatch[1] ?? 0)
    const m = Number(unitMatch[2] ?? 0)
    const s = Number(unitMatch[3] ?? 0)
    return Math.round(h * 3600 + m * 60 + s)
  }

  return undefined
}

function sanitizeTitleToFilename(title: string, fallback = 'media'): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\p{Cc}/gu, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '')
  if (!cleaned) return fallback
  return cleaned.length > 180 ? cleaned.slice(0, 180).trim() : cleaned
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseYtDlpProgressLine(line: string): ParsedEngineProgress | null {
  const clean = stripAnsi(line)
  if (!clean) return null

  const templateIdx = clean.indexOf('VELOX_PROGRESS:')
  if (templateIdx !== -1) {
    const payload = clean.slice(templateIdx + 'VELOX_PROGRESS:'.length).trim()
    const parts = payload.split('|')
    if (parts.length >= 5) {
      const bytesDownloaded = safeNonNegativeNumber(parts[0])
      const totalBytes = safeNonNegativeNumber(parts[1]) ?? safeNonNegativeNumber(parts[2])
      const speedBytesPerSec = safeNonNegativeNumber(parts[3])
      const etaSeconds = safeNonNegativeNumber(parts[4])
      const currentItem = safePositiveInt(parts[5])
      const totalItems = safePositiveInt(parts[6])
      const percent =
        bytesDownloaded !== undefined && totalBytes !== undefined && totalBytes > 0
          ? Math.min(100, Number(((bytesDownloaded / totalBytes) * 100).toFixed(2)))
          : undefined
      return {
        phase: 'downloading',
        bytesDownloaded,
        totalBytes,
        speedBytesPerSec,
        etaSeconds,
        percent,
        currentItem,
        totalItems
      }
    }
  }

  const mergerMatch = /^\[Merger\]\s+Merging formats into\s+"?(.+?)"?$/i.exec(clean)
  if (mergerMatch?.[1]) {
    return { phase: 'merging', outputFilePath: mergerMatch[1].trim() }
  }

  const extractAudioMatch = /^\[ExtractAudio\]\s+Destination:\s*(.+)$/i.exec(clean)
  if (extractAudioMatch?.[1]) {
    return { phase: 'processing', outputFilePath: extractAudioMatch[1].trim() }
  }

  if (
    /^\[(?:Merger|VideoRemuxer|ExtractAudio|Fixup[^\]]*|ModifyChapters|EmbedThumbnail|Metadata|SponsorBlock|ffmpeg[^\]]*)\]/i.test(
      clean
    )
  ) {
    return {
      phase: /^\[(?:Merger|VideoRemuxer)\]/i.test(clean) ? 'merging' : 'processing'
    }
  }

  const itemMatch = /^\[download\]\s+Downloading\s+(?:item|video)\s+(\d+)\s+of\s+(\d+)/i.exec(clean)
  if (itemMatch) {
    const currentItem = Number(itemMatch[1])
    const totalItems = Number(itemMatch[2])
    return {
      phase: 'downloading',
      currentItem,
      totalItems
    }
  }

  const destMatch = /^\[download\]\s+Destination:\s*(.+)$/i.exec(clean)
  if (destMatch?.[1]) {
    return { phase: 'downloading', outputFilePath: destMatch[1].trim() }
  }

  const alreadyMatch = /^\[download\]\s+(.+?)\s+has already been downloaded$/i.exec(clean)
  if (alreadyMatch?.[1]) {
    return { phase: 'completed', percent: 100, outputFilePath: alreadyMatch[1].trim() }
  }

  const progressMatch =
    /^\[download\]\s+(\d+(?:\.\d+)?)%(?:\s+of\s+~?\s*(\d+(?:\.\d+)?)\s*([KMGT]?i?B))?(?:.*?\bat\s+(\d+(?:\.\d+)?)\s*([KMGT]?i?B)\/s)?(?:.*?\bETA\s+(\d+(?:\.\d+)?[hms][hms0-9.]*|[0-9:]+))?/i.exec(
      clean
    )
  if (progressMatch) {
    const percent = Math.min(100, Number(progressMatch[1]))
    const totalBytes =
      progressMatch[2] && progressMatch[3]
        ? parseSizeToken(progressMatch[2], progressMatch[3])
        : undefined
    const bytesDownloaded =
      totalBytes !== undefined ? Math.round((percent / 100) * totalBytes) : undefined
    const speedBytesPerSec =
      progressMatch[4] && progressMatch[5]
        ? parseSizeToken(progressMatch[4], progressMatch[5])
        : undefined
    const etaSeconds = progressMatch[6] ? parseEta(progressMatch[6]) : undefined
    return {
      phase: 'downloading',
      percent,
      totalBytes,
      bytesDownloaded,
      speedBytesPerSec,
      etaSeconds
    }
  }

  return null
}

export function parseSpotdlProgressLine(line: string): ParsedEngineProgress | null {
  const clean = stripAnsi(line)
  if (!clean) return null

  const foundMatch = /\bFound\s+(\d+)\s+songs?\b/i.exec(clean)
  if (foundMatch) {
    return {
      phase: 'downloading',
      totalItems: Number(foundMatch[1])
    }
  }

  if (/\bProcessing\s+query\b/i.test(clean)) {
    return { phase: 'probing' }
  }

  if (/\bConverting\b/i.test(clean)) {
    return { phase: 'processing' }
  }

  const downloadedMatch = /\bDownloaded\s+"([^"]+)"/i.exec(clean)
  if (downloadedMatch?.[1]) {
    return {
      phase: 'downloading',
      outputFilePath: downloadedMatch[1].trim()
    }
  }

  const itemMatch = /\[(\d+)\s*\/\s*(\d+)\]/.exec(clean)
  const currentItem = itemMatch ? Number(itemMatch[1]) : undefined
  const totalItems = itemMatch ? Number(itemMatch[2]) : undefined

  const ratioMatch =
    /(\d+(?:\.\d+)?)\s*(?:([KMGT]?i?B)\s*)?\/\s*(\d+(?:\.\d+)?)\s*([KMGT]?i?B)\b/i.exec(clean)
  const bytesDownloaded = ratioMatch
    ? parseSizeToken(ratioMatch[1], ratioMatch[2] || ratioMatch[4])
    : undefined
  const totalBytes = ratioMatch ? parseSizeToken(ratioMatch[3], ratioMatch[4]) : undefined

  const speedMatch = /(\d+(?:\.\d+)?)\s*([KMGT]?i?B)\/s\b/i.exec(clean)
  const speedBytesPerSec = speedMatch ? parseSizeToken(speedMatch[1], speedMatch[2]) : undefined

  const pctMatch = /(\d+(?:\.\d+)?)%/.exec(clean)
  const percent = pctMatch
    ? Math.min(100, Number(pctMatch[1]))
    : bytesDownloaded !== undefined && totalBytes !== undefined && totalBytes > 0
      ? Math.min(100, Number(((bytesDownloaded / totalBytes) * 100).toFixed(2)))
      : undefined

  if (
    percent !== undefined ||
    bytesDownloaded !== undefined ||
    speedBytesPerSec !== undefined ||
    currentItem !== undefined
  ) {
    return {
      phase: 'downloading',
      percent,
      bytesDownloaded,
      totalBytes,
      speedBytesPerSec,
      currentItem,
      totalItems
    }
  }

  return null
}

export function parseM3u8ProgressLine(line: string): ParsedEngineProgress | null {
  const clean = stripAnsi(line)
  if (!clean) return null

  if (/\b(?:Muxing|Binary merging|Merging)\b/i.test(clean)) {
    return { phase: 'merging' }
  }

  if (/^(?:Task\s+)?Done\b/i.test(clean)) {
    return { phase: 'completed', percent: 100 }
  }

  const segMatch = /\bProgress:\s*(\d+)\s*\/\s*(\d+)(?:\s*\((\d+(?:\.\d+)?)%\))?/i.exec(clean)
  const currentItem = segMatch ? Number(segMatch[1]) : undefined
  const totalItems = segMatch ? Number(segMatch[2]) : undefined

  const pctMatch = segMatch?.[3] ? [segMatch[3], segMatch[3]] : /(\d+(?:\.\d+)?)%/.exec(clean)
  const percent = pctMatch ? Math.min(100, Number(pctMatch[1])) : undefined

  const sizeMatch =
    /(\d+(?:\.\d+)?)\s*([KMGT]?i?B)\s*\/\s*(\d+(?:\.\d+)?)\s*([KMGT]?i?B)\b/i.exec(clean)
  const bytesDownloaded = sizeMatch ? parseSizeToken(sizeMatch[1], sizeMatch[2]) : undefined
  const totalBytes = sizeMatch ? parseSizeToken(sizeMatch[3], sizeMatch[4]) : undefined

  const speedMatch = /(\d+(?:\.\d+)?)\s*([KMGT]?i?B)\/s\b/i.exec(clean)
  const speedBytesPerSec = speedMatch ? parseSizeToken(speedMatch[1], speedMatch[2]) : undefined

  const etaMatch = /\bETA[:\s]+(\d+(?:\.\d+)?[hms][hms0-9.]*|[0-9:]+)/i.exec(clean)
  const etaSeconds = etaMatch ? parseEta(etaMatch[1]) : undefined

  if (
    currentItem !== undefined ||
    percent !== undefined ||
    bytesDownloaded !== undefined ||
    speedBytesPerSec !== undefined
  ) {
    return {
      phase: 'downloading',
      currentItem,
      totalItems,
      percent,
      bytesDownloaded,
      totalBytes,
      speedBytesPerSec,
      etaSeconds
    }
  }

  return null
}

export function parseLuxProgressLine(line: string): ParsedEngineProgress | null {
  const clean = stripAnsi(line)
  if (!clean) return null

  if (/\bMerging\b/i.test(clean)) {
    return { phase: 'merging' }
  }

  const sizeMatch =
    /(\d+(?:\.\d+)?)\s*([KMGT]?i?B)\s*\/\s*(\d+(?:\.\d+)?)\s*([KMGT]?i?B)\b/i.exec(clean)
  const pctMatch = /(\d+(?:\.\d+)?)%/.exec(clean)
  const speedMatch = /(\d+(?:\.\d+)?)\s*([KMGT]?i?B)\/s\b/i.exec(clean)

  if (!sizeMatch && !pctMatch && !speedMatch) return null

  const bytesDownloaded = sizeMatch ? parseSizeToken(sizeMatch[1], sizeMatch[2]) : undefined
  const totalBytes = sizeMatch ? parseSizeToken(sizeMatch[3], sizeMatch[4]) : undefined
  const percent = pctMatch
    ? Math.min(100, Number(pctMatch[1]))
    : bytesDownloaded !== undefined && totalBytes !== undefined && totalBytes > 0
      ? Math.min(100, Number(((bytesDownloaded / totalBytes) * 100).toFixed(2)))
      : undefined
  const speedBytesPerSec = speedMatch ? parseSizeToken(speedMatch[1], speedMatch[2]) : undefined

  let etaSeconds: number | undefined
  const afterSpeed = speedMatch ? clean.slice(speedMatch.index + speedMatch[0].length).trim() : ''
  if (afterSpeed) {
    const etaToken = afterSpeed.split(/\s+/)[0]
    if (etaToken) etaSeconds = parseEta(etaToken)
  }

  return {
    phase: 'downloading',
    bytesDownloaded,
    totalBytes,
    percent,
    speedBytesPerSec,
    etaSeconds
  }
}

export function parseGalleryProgressLine(line: string): ParsedEngineProgress | null {
  const clean = stripAnsi(line)
  if (!clean) return null

  // gallery-dl / instaloader item counter: [1/25] ...
  const counterMatch = /^\[\s*(\d+)\s*\/\s*(\d+)\s*\](?:\s+(.*))?$/.exec(clean)
  if (counterMatch) {
    const currentItem = Number(counterMatch[1])
    const totalItems = Number(counterMatch[2])
    const rest = counterMatch[3]?.trim() ?? ''
    const percent =
      totalItems > 0 ? Math.min(100, Number(((currentItem / totalItems) * 100).toFixed(2))) : undefined

    let outputFilePath: string | undefined
    if (rest && !/^(?:Downloading|Getting|Retrieving|Skipping|Updating)\b/i.test(rest)) {
      outputFilePath = rest.replace(/^#?\s*/, '')
    } else {
      const savedMatch = /\b(?:into|to)\s+"?([^"]+)"?$/i.exec(rest)
      if (savedMatch?.[1]) outputFilePath = savedMatch[1].trim()
    }

    return {
      phase: 'downloading',
      currentItem,
      totalItems,
      percent,
      outputFilePath
    }
  }

  // gallery-dl prints saved path directly (or prefixed with "# " if skipped)
  const filePathMatch =
    /^(?:#\s*)?((?:[A-Za-z]:[\\/]|\/|\.[\\/])[^\r\n]+\.(?:jpg|jpeg|png|gif|webp|avif|heic|tiff|jfif|bmp|svg|mp4|webm|mkv|mov|m4a|mp3))$/i.exec(
      clean
    )
  if (filePathMatch?.[1]) {
    return {
      phase: 'downloading',
      outputFilePath: filePathMatch[1].trim()
    }
  }

  // instaloader output lines such as "2024-01-01_12-00-00_UTC.jpg exists" or "-> path"
  const arrowMatch = /\s->\s(.+)$/.exec(clean)
  if (arrowMatch?.[1]) {
    return {
      phase: 'downloading',
      outputFilePath: arrowMatch[1].trim()
    }
  }

  return null
}

export function parseAria2RpcStatus(status: unknown): ParsedEngineProgress | null {
  if (!isRecord(status)) return null

  const bytesDownloaded = safeNonNegativeNumber(status.completedLength)
  const totalBytes = safeNonNegativeNumber(status.totalLength)
  const speedBytesPerSec = safeNonNegativeNumber(status.downloadSpeed)
  const rpcStatus = typeof status.status === 'string' ? status.status : ''

  let outputFilePath: string | undefined
  if (Array.isArray(status.files) && status.files.length > 0 && isRecord(status.files[0])) {
    const firstPath = status.files[0].path
    if (typeof firstPath === 'string' && firstPath.trim()) {
      outputFilePath = firstPath.trim()
    }
  }

  const percent =
    rpcStatus === 'complete'
      ? 100
      : bytesDownloaded !== undefined && totalBytes !== undefined && totalBytes > 0
        ? Math.min(100, Number(((bytesDownloaded / totalBytes) * 100).toFixed(2)))
        : undefined

  const etaSeconds =
    speedBytesPerSec !== undefined &&
    speedBytesPerSec > 0 &&
    bytesDownloaded !== undefined &&
    totalBytes !== undefined &&
    totalBytes > bytesDownloaded
      ? Math.ceil((totalBytes - bytesDownloaded) / speedBytesPerSec)
      : undefined

  const phase: SmartMediaPhase = rpcStatus === 'complete' ? 'completed' : 'downloading'

  return {
    phase,
    bytesDownloaded,
    totalBytes,
    speedBytesPerSec,
    etaSeconds,
    percent,
    outputFilePath
  }
}

export function parseRcloneRcStats(stats: unknown): ParsedEngineProgress | null {
  if (!isRecord(stats)) return null

  const bytesDownloaded = safeNonNegativeNumber(stats.bytes)
  const totalBytes = safeNonNegativeNumber(stats.totalBytes)
  const speedBytesPerSec = safeNonNegativeNumber(stats.speed)
  const etaSeconds = safeNonNegativeNumber(stats.eta)
  const currentItem = safePositiveInt(stats.transfers)
  const totalItems = safePositiveInt(stats.totalTransfers)

  const percent =
    bytesDownloaded !== undefined && totalBytes !== undefined && totalBytes > 0
      ? Math.min(100, Number(((bytesDownloaded / totalBytes) * 100).toFixed(2)))
      : undefined

  const phase: SmartMediaPhase =
    totalBytes !== undefined &&
    totalBytes > 0 &&
    bytesDownloaded !== undefined &&
    bytesDownloaded >= totalBytes &&
    (speedBytesPerSec ?? 0) === 0
      ? 'completed'
      : 'downloading'

  return {
    phase,
    bytesDownloaded,
    totalBytes,
    speedBytesPerSec,
    etaSeconds,
    percent,
    currentItem,
    totalItems
  }
}

export function parseYtDlpMetadataJson(jsonStr: string): ParsedMediaMetadata {
  const data = JSON.parse(jsonStr) as Record<string, unknown>

  const title =
    typeof data.title === 'string' && data.title.trim()
      ? data.title.trim()
      : typeof data.fulltitle === 'string' && data.fulltitle.trim()
        ? data.fulltitle.trim()
        : 'Media Download'

  let thumbnailUrl: string | undefined
  if (typeof data.thumbnail === 'string' && data.thumbnail.trim()) {
    thumbnailUrl = data.thumbnail.trim()
  } else if (Array.isArray(data.thumbnails)) {
    for (let i = data.thumbnails.length - 1; i >= 0; i -= 1) {
      const thumb = data.thumbnails[i]
      if (isRecord(thumb) && typeof thumb.url === 'string' && thumb.url.trim()) {
        thumbnailUrl = thumb.url.trim()
        break
      }
    }
  }

  const durationSec = safeNonNegativeNumber(data.duration)

  let itemCount = safePositiveInt(data.playlist_count)
  if (itemCount === undefined && Array.isArray(data.entries)) {
    itemCount = data.entries.length > 0 ? data.entries.length : undefined
  }

  const rawFormats = Array.isArray(data.formats) ? data.formats.filter(isRecord) : []

  let bestAudioBytes: number | null = null
  for (const fmt of rawFormats) {
    const vcodec = typeof fmt.vcodec === 'string' ? fmt.vcodec : undefined
    const acodec = typeof fmt.acodec === 'string' ? fmt.acodec : undefined
    if (vcodec === 'none' && acodec && acodec !== 'none') {
      const size =
        safeNonNegativeNumber(fmt.filesize) ?? safeNonNegativeNumber(fmt.filesize_approx) ?? null
      if (size !== null && (bestAudioBytes === null || size > bestAudioBytes)) {
        bestAudioBytes = size
      }
    }
  }

  const heightBestBytes = new Map<number, number | null>()
  let hasVideoFormat = false

  for (const fmt of rawFormats) {
    const vcodec = typeof fmt.vcodec === 'string' ? fmt.vcodec : undefined
    const acodec = typeof fmt.acodec === 'string' ? fmt.acodec : undefined
    const size = safeNonNegativeNumber(fmt.filesize) ?? safeNonNegativeNumber(fmt.filesize_approx) ?? null

    if (vcodec === 'none' && acodec && acodec !== 'none') {
      continue
    }

    if (vcodec && vcodec !== 'none') {
      hasVideoFormat = true
      const height = safePositiveInt(fmt.height)
      if (height !== undefined && height >= 144) {
        const isMuxed = Boolean(acodec && acodec !== 'none')
        const estimated =
          size !== null ? (isMuxed ? size : size + (bestAudioBytes ?? 0)) : null
        const prev = heightBestBytes.get(height) ?? null
        if (!heightBestBytes.has(height) || (estimated !== null && (prev === null || estimated > prev))) {
          heightBestBytes.set(height, estimated)
        }
      }
    }
  }

  const formats: MediaFormatOption[] = []
  const sortedHeights = Array.from(heightBestBytes.keys()).sort((a, b) => b - a)

  if (sortedHeights.length > 0) {
    for (const h of sortedHeights) {
      formats.push({
        id: `bestvideo[height<=${h}]+bestaudio/best[height<=${h}]`,
        label: `${h}p MP4`,
        mediaKind: 'video',
        ext: 'mp4',
        resolution: `${h}p`,
        estimatedBytes: heightBestBytes.get(h) ?? null
      })
    }
  } else if (hasVideoFormat || data.vcodec !== 'none') {
    for (const h of [1080, 720, 480]) {
      formats.push({
        id: `bestvideo[height<=${h}]+bestaudio/best[height<=${h}]`,
        label: `${h}p MP4`,
        mediaKind: 'video',
        ext: 'mp4',
        resolution: `${h}p`,
        estimatedBytes: null
      })
    }
  }

  formats.push(
    {
      id: 'audio-mp3',
      label: 'Audio Only (MP3)',
      mediaKind: 'audio',
      ext: 'mp3',
      estimatedBytes: bestAudioBytes
    },
    {
      id: 'audio-m4a',
      label: 'Audio Only (M4A)',
      mediaKind: 'audio',
      ext: 'm4a',
      estimatedBytes: bestAudioBytes
    }
  )

  const primary = formats[0]
  const category = primary?.mediaKind === 'audio' ? 'audio' : 'video'
  const totalBytes =
    primary?.estimatedBytes ??
    safeNonNegativeNumber(data.filesize) ??
    safeNonNegativeNumber(data.filesize_approx) ??
    null
  const suggestedFileName = `${sanitizeTitleToFilename(title)}.${primary?.ext ?? 'mp4'}`

  return {
    kind: 'smart-media',
    category,
    engine: 'video',
    title,
    thumbnailUrl,
    durationSec,
    itemCount,
    formats,
    totalBytes,
    suggestedFileName,
    contentType: category === 'audio' ? 'audio/mpeg' : 'video/mp4'
  }
}

export function parseLuxMetadataJson(jsonStr: string): ParsedMediaMetadata {
  const parsed = JSON.parse(jsonStr) as unknown
  const entries = Array.isArray(parsed) ? parsed.filter(isRecord) : isRecord(parsed) ? [parsed] : []
  const first = entries[0] ?? {}

  const title =
    typeof first.title === 'string' && first.title.trim() ? first.title.trim() : 'Media Download'
  const itemCount = entries.length > 1 ? entries.length : undefined
  const isAudioOnly = typeof first.type === 'string' && first.type.toLowerCase() === 'audio'

  const formats: MediaFormatOption[] = []
  const seenLabels = new Set<string>()

  if (isRecord(first.streams)) {
    const streamEntries = Object.entries(first.streams)
      .filter(([, val]) => isRecord(val))
      .map(([key, val]) => {
        const rec = val as Record<string, unknown>
        const id = typeof rec.id === 'string' && rec.id ? rec.id : key
        const quality = typeof rec.quality === 'string' && rec.quality.trim() ? rec.quality.trim() : id
        const ext = typeof rec.ext === 'string' && rec.ext.trim() ? rec.ext.trim() : isAudioOnly ? 'mp3' : 'mp4'
        const size = safeNonNegativeNumber(rec.size) ?? null
        return { id, quality, ext, size }
      })
      .sort((a, b) => (b.size ?? 0) - (a.size ?? 0))

    for (const s of streamEntries) {
      const label = `${s.quality} ${s.ext.toUpperCase()}`
      if (seenLabels.has(label)) continue
      seenLabels.add(label)
      formats.push({
        id: s.id ? `lux:${s.id}` : 'default',
        label,
        mediaKind: isAudioOnly ? 'audio' : 'video',
        ext: s.ext,
        resolution: /\d+p/i.test(s.quality) ? s.quality : undefined,
        estimatedBytes: s.size
      })
    }
  }

  if (formats.length === 0) {
    formats.push({
      id: 'default',
      label: isAudioOnly ? 'Audio Only (MP3)' : 'Best Quality (MP4)',
      mediaKind: isAudioOnly ? 'audio' : 'video',
      ext: isAudioOnly ? 'mp3' : 'mp4',
      estimatedBytes: null
    })
  }

  const primary = formats[0]
  return {
    kind: 'smart-media',
    category: isAudioOnly ? 'audio' : 'video',
    engine: 'video',
    title,
    itemCount,
    formats,
    totalBytes: primary.estimatedBytes ?? null,
    suggestedFileName: `${sanitizeTitleToFilename(title)}.${primary.ext}`,
    contentType: isAudioOnly ? 'audio/mpeg' : 'video/mp4'
  }
}
