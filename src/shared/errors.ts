const IPC_INVOKE_PREFIX = /^Error invoking remote method '[^']*':\s*/
const NESTED_ERROR_PREFIX = /^Error:\s*/

/** A link that worked and then stopped: signed links run out, and a server turns them away. */
const LINK_REFUSED = /status (401|403|404|410|416) for range request/

/** Whether an error says the server refused this download's byte range: its link is no longer
 * good, and a fresh one to the same file is what carries on. */
export function linkRefused(error: string | undefined | null): boolean {
  return !!error && LINK_REFUSED.test(error)
}

const ERROR_HINTS: Array<{ pattern: RegExp; message: string }> = [
  {
    pattern: /ENOSPC|EDQUOT/,
    message:
      'There isn’t enough space to save this download. Free up space or choose another folder.'
  },
  {
    pattern: /EACCES|EPERM/,
    message:
      'VeloxGet doesn’t have permission to access this file or folder. Check its permissions or choose another folder.'
  },
  {
    pattern: /ENOENT/,
    message: 'The file or folder is missing. Check the download location and try again.'
  },
  { pattern: /EROFS/, message: 'This drive is read-only. Choose another download folder.' },
  {
    pattern: /EIO/,
    message: 'VeloxGet couldn’t read or write the download. Check the drive and try again.'
  },
  {
    pattern:
      /Invalid torrent metadata|Invalid torrent|Invalid info hash|Invalid infoHash|Invalid magnet/i,
    message: 'VeloxGet couldn’t read this torrent. Try another magnet link or .torrent file.'
  },
  {
    pattern: LINK_REFUSED,
    message: 'This link no longer works. Paste a new link to continue.'
  },
  {
    pattern: /Download is incomplete/,
    message: 'VeloxGet couldn’t download every part of the file. Try downloading again.'
  },
  {
    pattern: /Download file size does not match/,
    message:
      'The downloaded file has an unexpected size. VeloxGet couldn’t save the completed file. Try downloading again.'
  },
  {
    pattern: /Proxy authentication required|HTTP 407/i,
    message: 'Proxy authentication failed — check your proxy username and password.'
  },
  {
    pattern: /SOCKS5 authentication failed/i,
    message: 'SOCKS5 proxy authentication failed — check your username and password.'
  },
  {
    pattern: /Connecting to proxy .* timed out/i,
    message: 'Connecting to proxy timed out — check the proxy host, port, and your network.'
  },
  {
    pattern: /Proxy CONNECT failed/i,
    message: 'The HTTP proxy rejected the connection request.'
  },
  {
    pattern: /SOCKS[45] connection (?:rejected|failed)/i,
    message: 'The SOCKS proxy rejected the connection — check your proxy settings.'
  },
  {
    pattern: /ENOTFOUND|EAI_AGAIN/,
    message: 'VeloxGet couldn’t find the server. Check the link and your connection.'
  },
  {
    pattern: /ECONNREFUSED/,
    message: 'The server refused the connection. Try again later.'
  },
  {
    pattern: /ECONNRESET|socket hang up/,
    message: 'The connection was interrupted. Try again in a moment.'
  },
  {
    pattern: /ETIMEDOUT|ESOCKETTIMEDOUT/,
    message: 'The connection timed out. Check your network and try again.'
  },
  {
    // What Node and OpenSSL say, not any message that names a file or host with TLS or SSL in it.
    pattern: /certificate|SSL routines|secure TLS connection/,
    message:
      'The server’s security certificate couldn’t be verified. Check the link or try again later.'
  },
  {
    pattern: /Invalid URL|ERR_INVALID_URL/,
    message: 'That doesn’t look like a valid link.'
  },
  {
    pattern: /(?:Server responded with|Unexpected) status 401\b/,
    message: 'This link requires authentication. Try a direct download link.'
  },
  {
    pattern: /(?:Server responded with|Unexpected) status 403\b/,
    message: 'The server denied access to this file. Check the link or try a new one.'
  },
  {
    pattern: /(?:Server responded with|Unexpected) status 404\b/,
    message: 'The file couldn’t be found. Check the link and try again.'
  },
  {
    pattern: /(?:Server responded with|Unexpected) status 4\d\d\b/,
    message: 'The server rejected the download. Check the link and try again.'
  },
  {
    pattern: /(?:Server responded with|Unexpected) status 5\d\d\b/,
    message: 'The server is having trouble. Try again later.'
  }
]

const ENGINE_ERROR_HINTS: Array<{ pattern: RegExp; message: string }> = [
  {
    pattern: /\bHTTP\s+Error\s+403\b|\b403\s*:?\s*Forbidden\b/i,
    message: 'VeloxGet couldn’t access this media source (HTTP 403).'
  },
  {
    pattern: /\bHTTP\s+Error\s+429\b|\b429\b.*\bToo\s+Many\s+Requests\b|\bToo\s+Many\s+Requests\b/i,
    message: 'The media source is rate-limiting requests (HTTP 429). Wait a moment and try again.'
  },
  {
    pattern: /\bHTTP\s+Error\s+404\b|\b404\s*:?\s*Not\s+Found\b/i,
    message: 'VeloxGet couldn’t find this media source (HTTP 404). Check the link and try again.'
  },
  {
    pattern: /\bHTTP\s+Error\s+401\b|\b401\s*:?\s*Unauthorized\b/i,
    message: 'This media source requires authentication (HTTP 401).'
  },
  {
    pattern: /\bPrivate\s+video\b|\bThis\s+video\s+is\s+private\b/i,
    message: 'This media is private and can’t be accessed by VeloxGet.'
  },
  {
    pattern:
      /\bSign\s+in\s+to\s+confirm\b|\bconfirm\s+(?:you(?:'|’)?re|that\s+you\s+are)\s+not\s+a\s+bot\b|\bSign\s+in\s+to\s+view\b/i,
    message:
      'This media source requires sign-in or verification and can’t be downloaded directly.'
  },
  {
    pattern: /\bVideo\s+unavailable\b|\bThis\s+video\s+is\s+unavailable\b/i,
    message: 'This media is unavailable or has been removed.'
  },
  {
    pattern: /\bUnsupported\s+URL\b|\bno\s+suitable\s+extractor\b/i,
    message: 'VeloxGet doesn’t support media extraction for this link.'
  },
  {
    pattern: /\bNo\s+space\s+left(?:\s+on\s+device)?\b/i,
    message:
      'There isn’t enough space to save this download. Free up space or choose another folder.'
  },
  {
    pattern:
      /\b(?:muxer|muxing|remux(?:ing)?|postprocessing|audio\s+conversion)\b.*\b(?:error|failed|unable)\b|\b(?:error|failed)\b.*\b(?:muxer|muxing|remux(?:ing)?|postprocessing|audio\s+conversion)\b/i,
    message: 'VeloxGet couldn’t finish processing the media streams. Try another format or try again.'
  },
  {
    pattern: /\bCan\s+Not\s+Find\s+ffmpeg\b/i,
    message: 'VeloxGet media processor component is not available.'
  },
  {
    pattern: /\bCannot\s+read\s+keys\b|\bSystem\.InvalidOperationException\b/i,
    message: 'VeloxGet media processor component is not available.'
  },
  {
    pattern:
      /\bNo\s+matching\s+distribution\s+found\b|\bCould\s+not\s+find\s+a\s+version\s+that\s+satisfies\b|\bfrom\s+versions:\s*none\b/i,
    message: 'VeloxGet could not install a required media component. Please check your internet connection.'
  },
  {
    pattern:
      /\b(?:ffmpeg|ffprobe)\b.*\b(?:not\s+found|missing|exited|failed|error)\b|\b(?:not\s+found|missing)\b.*\b(?:ffmpeg|ffprobe)\b/i,
    message: 'VeloxGet couldn’t process the media streams. Try again or choose another format.'
  }
]

const BANNED_ENGINE_NAMES =
  /\b(?:yt[-_]?dlp|spot[-_]?dl|n[-_]?m3u8dl(?:[-_]?cli)?|lux|gallery[-_]?dl|gallerydl|instaloader|aria2c?|rclone|ffmpeg|ffprobe)(?:[-_.](?:v?\d+(?:\.\d+)*|win(?:32|64)?|windows|amd64|x86_64|64bit|32bit|build\d+|cli|py\d+|none|any))*\b(?:\.(?:exe|whl|zip))?/gi

/**
 * Strips third-party engine names, local executable/venv paths, OS command prefixes, and raw
 * stack traces from error/status text while preserving user URLs (`https?://` and `rclone://`).
 */
export function sanitizeEngineMessage(raw: string): string {
  if (!raw) return ''

  const urlPlaceholders: string[] = []
  let text = raw.replace(/(?:https?|rclone):\/\/[^\s"'<>)\]]+/gi, (match) => {
    const token = `\uE000VELOX_URL_${urlPlaceholders.length}\uE001`
    urlPlaceholders.push(match)
    return token
  })

  // Strip "Command failed: <cmd>" header lines (or the entire line if nothing follows it).
  text = text.replace(/^(?:Error:\s*)?Command failed:\s*[^\r\n]*(?:\r?\n)+/i, '')
  if (/^(?:Error:\s*)?Command failed:/i.test(text.trim())) {
    return 'VeloxGet couldn’t complete this media task. Try again.'
  }

  // Strip JS/Node stack trace frames.
  text = text.replace(/\r?\n\s+at\s+[^\r\n]*/g, '')

  for (const { pattern, message } of ENGINE_ERROR_HINTS) {
    if (pattern.test(text)) return message
  }

  // Scrub local paths inside engines\, OpenSource-Downloaders\, .venv\, or *.exe binaries.
  text = text.replace(
    /"[^"\r\n]*?(?:engines|OpenSource-Downloaders|\.venv)[^"\r\n]*"/gi,
    'VeloxGet Media Engine'
  )
  text = text.replace(
    /(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s"'<>]*?(?:engines|OpenSource-Downloaders|\.venv)[^\s"'<>]*/gi,
    'VeloxGet Media Engine'
  )
  text = text.replace(/"(?:[A-Za-z]:[\\/]|\\\\|\/)[^"\r\n]*?\.exe"/gi, 'VeloxGet Media Engine')
  text = text.replace(/(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s"'<>]*?\.exe\b/gi, 'VeloxGet Media Engine')
  text = text.replace(
    /(^|[\s(])(?:\.venv|engines|OpenSource-Downloaders)[\\/][^\s"'<>)]+/gi,
    '$1VeloxGet Media Engine'
  )

  // Scrub any remaining standalone third-party engine names (and version/platform/.exe suffixes).
  text = text.replace(BANNED_ENGINE_NAMES, 'VeloxGet Media Engine')
  text = text.replace(
    /VeloxGet Media Engine(?:[\s,/:-]+VeloxGet Media Engine)+/g,
    'VeloxGet Media Engine'
  )

  // Restore masked URLs.
  text = text.replace(/\uE000VELOX_URL_(\d+)\uE001/g, (_match, index: string) => {
    return urlPlaceholders[Number(index)] ?? ''
  })

  const trimmed = text.trim()
  return trimmed || 'VeloxGet couldn’t complete this media task. Try again.'
}

/** Electron wraps a rejected IPC call as "Error invoking remote method 'x': Error: <message>" —
 * strip that framework noise and translate common network errors and internal consistency-check
 * failures into plain English. Used for both the pre-download probe and a download's own
 * `error` field, so a failure partway through a transfer reads exactly as friendly as one caught
 * before it started. */
export function describeError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  const stripped = raw.replace(IPC_INVOKE_PREFIX, '').replace(NESTED_ERROR_PREFIX, '')

  for (const { pattern, message } of ERROR_HINTS) {
    if (pattern.test(stripped)) return message
  }

  return sanitizeEngineMessage(stripped)
}
