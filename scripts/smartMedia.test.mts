import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  classifyContentTypeRoute,
  classifyUrlRoute,
  validateSmartMediaUrl
} from '../src/main/download/probeRouter.ts'
import {
  parseAria2RpcStatus,
  parseGalleryProgressLine,
  parseLuxMetadataJson,
  parseLuxProgressLine,
  parseM3u8ProgressLine,
  parseRcloneRcStats,
  parseSpotdlProgressLine,
  parseYtDlpMetadataJson,
  parseYtDlpProgressLine
} from '../src/main/engines/parsers.ts'
import { applyDownloadUpdate } from '../src/shared/downloadUpdate.ts'
import { describeError, sanitizeEngineMessage } from '../src/shared/errors.ts'
import { taskbarProgress } from '../src/shared/taskbarProgress.ts'
import type { HttpBlockState, SmartMediaDownloadUpdate } from '../src/shared/types.ts'

const BANNED_UI_TOOLS = [
  /\byt[-_]?dlp\b/i,
  /\bspot[-_]?dl\b/i,
  /\bn[-_]?m3u8dl(?:[-_]?cli)?\b/i,
  /\blux\b/i,
  /\bgallery[-_]?dl\b/i,
  /\bgallerydl\b/i,
  /\binstaloader\b/i,
  /\baria2c?\b/i,
  /\brclone\b/i,
  /\bffmpeg\b/i,
  /\bffprobe\b/i
]

describe('parsers.ts — engine progress parsers', () => {
  test('parseYtDlpProgressLine handles structured VELOX_PROGRESS template and playlist items', () => {
    const parsed = parseYtDlpProgressLine(
      '\u001b[0;32mVELOX_PROGRESS:5242880|10485760|11000000|1048576|5|2|12\u001b[0m'
    )
    assert.deepEqual(parsed, {
      phase: 'downloading',
      bytesDownloaded: 5242880,
      totalBytes: 10485760,
      speedBytesPerSec: 1048576,
      etaSeconds: 5,
      percent: 50,
      currentItem: 2,
      totalItems: 12
    })

    // Falls back to total_bytes_estimate when total_bytes is NA, and handles missing totals cleanly
    const estimated = parseYtDlpProgressLine('VELOX_PROGRESS:100|NA|400|50|6|NA|NA')
    assert.deepEqual(estimated, {
      phase: 'downloading',
      bytesDownloaded: 100,
      totalBytes: 400,
      speedBytesPerSec: 50,
      etaSeconds: 6,
      percent: 25,
      currentItem: undefined,
      totalItems: undefined
    })

    const unknownTotal = parseYtDlpProgressLine('VELOX_PROGRESS:2048|NA|None|NA|NA|1|1')
    assert.equal(unknownTotal?.phase, 'downloading')
    assert.equal(unknownTotal?.bytesDownloaded, 2048)
    assert.equal(unknownTotal?.totalBytes, undefined)
    assert.equal(unknownTotal?.percent, undefined)
    assert.equal(unknownTotal?.currentItem, 1)
    assert.equal(unknownTotal?.totalItems, 1)
  })

  test('parseYtDlpProgressLine handles standard download, playlist, merging, processing, and invalid lines', () => {
    const std = parseYtDlpProgressLine('[download]  45.0% of ~100.00MiB at  4.00MiB/s ETA 01:15')
    assert.equal(std?.phase, 'downloading')
    assert.equal(std?.percent, 45)
    assert.equal(std?.totalBytes, 100 * 1024 ** 2)
    assert.equal(std?.bytesDownloaded, 45 * 1024 ** 2)
    assert.equal(std?.speedBytesPerSec, 4 * 1024 ** 2)
    assert.equal(std?.etaSeconds, 75)

    const noTotal = parseYtDlpProgressLine('[download]  12.5% of Unknown')
    assert.equal(noTotal?.phase, 'downloading')
    assert.equal(noTotal?.percent, 12.5)
    assert.equal(noTotal?.totalBytes, undefined)
    assert.equal(noTotal?.bytesDownloaded, undefined)

    assert.deepEqual(parseYtDlpProgressLine('[download] Downloading item 3 of 10'), {
      phase: 'downloading',
      currentItem: 3,
      totalItems: 10
    })

    assert.deepEqual(parseYtDlpProgressLine('[download] Destination: C:\\Temp\\clip.mp4'), {
      phase: 'downloading',
      outputFilePath: 'C:\\Temp\\clip.mp4'
    })

    assert.deepEqual(
      parseYtDlpProgressLine('[download] C:\\Temp\\clip.mp4 has already been downloaded'),
      {
        phase: 'completed',
        percent: 100,
        outputFilePath: 'C:\\Temp\\clip.mp4'
      }
    )

    assert.deepEqual(
      parseYtDlpProgressLine('[Merger] Merging formats into "C:\\Temp\\final.mp4"'),
      {
        phase: 'merging',
        outputFilePath: 'C:\\Temp\\final.mp4'
      }
    )

    assert.deepEqual(parseYtDlpProgressLine('[VideoRemuxer] Remuxing video'), {
      phase: 'merging'
    })

    assert.deepEqual(parseYtDlpProgressLine('[ExtractAudio] Destination: C:\\Temp\\song.mp3'), {
      phase: 'processing',
      outputFilePath: 'C:\\Temp\\song.mp3'
    })

    assert.deepEqual(parseYtDlpProgressLine('[EmbedThumbnail] Adding thumbnail'), {
      phase: 'processing'
    })

    assert.equal(parseYtDlpProgressLine(''), null)
    assert.equal(parseYtDlpProgressLine('\u001b[33m   \u001b[0m'), null)
    assert.equal(parseYtDlpProgressLine('[youtube] Extracting URL: https://youtu.be/abc'), null)
  })

  test('parseSpotdlProgressLine handles queries, song counts, progress ratios, converting, and invalid lines', () => {
    assert.deepEqual(
      parseSpotdlProgressLine('Processing query: https://open.spotify.com/track/1'),
      {
        phase: 'probing'
      }
    )

    assert.deepEqual(parseSpotdlProgressLine('Found 18 songs in Roadtrip (Playlist)'), {
      phase: 'downloading',
      totalItems: 18
    })

    assert.deepEqual(parseSpotdlProgressLine('Converting Artist - Song'), {
      phase: 'processing'
    })

    assert.deepEqual(parseSpotdlProgressLine('Downloaded "Artist - Song.mp3"'), {
      phase: 'downloading',
      outputFilePath: 'Artist - Song.mp3'
    })

    const progress = parseSpotdlProgressLine('[3/18] 2.50 / 5.00 MiB 50% 1.50 MiB/s')
    assert.equal(progress?.phase, 'downloading')
    assert.equal(progress?.currentItem, 3)
    assert.equal(progress?.totalItems, 18)
    assert.equal(progress?.bytesDownloaded, Math.round(2.5 * 1024 ** 2))
    assert.equal(progress?.totalBytes, 5 * 1024 ** 2)
    assert.equal(progress?.percent, 50)
    assert.equal(progress?.speedBytesPerSec, Math.round(1.5 * 1024 ** 2))

    // Computes percent from byte ratio when % token is omitted
    const ratioOnly = parseSpotdlProgressLine('1.00 MiB / 4.00 MiB 500 KB/s')
    assert.equal(ratioOnly?.percent, 25)
    assert.equal(ratioOnly?.speedBytesPerSec, 500_000)

    assert.equal(parseSpotdlProgressLine(''), null)
    assert.equal(parseSpotdlProgressLine('Skipping existing file'), null)
  })

  test('parseM3u8ProgressLine handles segment progress, merging, completion, and missing totals', () => {
    const line = parseM3u8ProgressLine('Progress: 120/400 (30.00%) 12.5MB/50MB 2.5MB/s ETA: 00:15')
    assert.deepEqual(line, {
      phase: 'downloading',
      currentItem: 120,
      totalItems: 400,
      percent: 30,
      bytesDownloaded: 12_500_000,
      totalBytes: 50_000_000,
      speedBytesPerSec: 2_500_000,
      etaSeconds: 15
    })

    const unitEta = parseM3u8ProgressLine('Progress: 10/20 50.0% ETA 1m5s')
    assert.equal(unitEta?.currentItem, 10)
    assert.equal(unitEta?.totalItems, 20)
    assert.equal(unitEta?.percent, 50)
    assert.equal(unitEta?.bytesDownloaded, undefined)
    assert.equal(unitEta?.etaSeconds, 65)

    assert.deepEqual(parseM3u8ProgressLine('Binary merging...'), { phase: 'merging' })
    assert.deepEqual(parseM3u8ProgressLine('Muxing streams into output.mp4'), { phase: 'merging' })
    assert.deepEqual(parseM3u8ProgressLine('Task Done'), { phase: 'completed', percent: 100 })
    assert.equal(parseM3u8ProgressLine('   '), null)
    assert.equal(parseM3u8ProgressLine('Reading playlist metadata'), null)
  })

  test('parseLuxProgressLine handles size/percent/speed/ETA, merging, and invalid lines', () => {
    const parsed = parseLuxProgressLine('15.00 MiB / 50.00 MiB [====>---] 30.00% 2.00 MiB/s 18s')
    assert.deepEqual(parsed, {
      phase: 'downloading',
      bytesDownloaded: 15 * 1024 ** 2,
      totalBytes: 50 * 1024 ** 2,
      percent: 30,
      speedBytesPerSec: 2 * 1024 ** 2,
      etaSeconds: 18
    })

    // Missing percent computes from ratio; missing ETA yields undefined
    const noPct = parseLuxProgressLine('10.00 MiB / 40.00 MiB 1.00 MiB/s')
    assert.equal(noPct?.percent, 25)
    assert.equal(noPct?.etaSeconds, undefined)

    assert.deepEqual(parseLuxProgressLine('Merging video and audio parts'), { phase: 'merging' })
    assert.equal(parseLuxProgressLine(''), null)
    assert.equal(parseLuxProgressLine('Site: Example'), null)
  })

  test('parseGalleryProgressLine handles item counters, paths, instaloader arrows, and noise', () => {
    assert.deepEqual(parseGalleryProgressLine('[1/25] C:\\Downloads\\01.jpg'), {
      phase: 'downloading',
      currentItem: 1,
      totalItems: 25,
      percent: 4,
      outputFilePath: 'C:\\Downloads\\01.jpg'
    })

    assert.deepEqual(
      parseGalleryProgressLine('[3/12] Downloading photo into "C:\\Downloads\\3.jpg"'),
      {
        phase: 'downloading',
        currentItem: 3,
        totalItems: 12,
        percent: 25,
        outputFilePath: 'C:\\Downloads\\3.jpg'
      }
    )

    assert.deepEqual(parseGalleryProgressLine('[4/12] Getting post metadata'), {
      phase: 'downloading',
      currentItem: 4,
      totalItems: 12,
      percent: 33.33,
      outputFilePath: undefined
    })

    assert.deepEqual(parseGalleryProgressLine('# /tmp/gallery/photo.webp'), {
      phase: 'downloading',
      outputFilePath: '/tmp/gallery/photo.webp'
    })

    for (const ext of ['avif', 'heic', 'tiff', 'jfif']) {
      assert.deepEqual(parseGalleryProgressLine(`C:\\Downloads\\photo.${ext}`), {
        phase: 'downloading',
        outputFilePath: `C:\\Downloads\\photo.${ext}`
      })
    }

    assert.deepEqual(
      parseGalleryProgressLine('2024-01-01_12-00-00_UTC.jpg -> C:\\Downloads\\post.mp4'),
      {
        phase: 'downloading',
        outputFilePath: 'C:\\Downloads\\post.mp4'
      }
    )

    assert.equal(parseGalleryProgressLine(''), null)
    assert.equal(parseGalleryProgressLine('Logged in successfully'), null)
  })

  test('parseAria2RpcStatus normalizes active, complete, missing totals, and invalid inputs', () => {
    assert.deepEqual(
      parseAria2RpcStatus({
        status: 'active',
        completedLength: '2500',
        totalLength: '10000',
        downloadSpeed: '500',
        files: [{ path: 'C:\\Downloads\\archive.iso' }]
      }),
      {
        phase: 'downloading',
        bytesDownloaded: 2500,
        totalBytes: 10000,
        speedBytesPerSec: 500,
        etaSeconds: 15,
        percent: 25,
        outputFilePath: 'C:\\Downloads\\archive.iso'
      }
    )

    assert.deepEqual(
      parseAria2RpcStatus({
        status: 'complete',
        completedLength: '10000',
        totalLength: '10000',
        downloadSpeed: '0',
        files: []
      }),
      {
        phase: 'completed',
        bytesDownloaded: 10000,
        totalBytes: 10000,
        speedBytesPerSec: 0,
        etaSeconds: undefined,
        percent: 100,
        outputFilePath: undefined
      }
    )

    const unknownTotal = parseAria2RpcStatus({
      status: 'active',
      completedLength: '1024',
      totalLength: '0',
      downloadSpeed: '0'
    })
    assert.equal(unknownTotal?.percent, undefined)
    assert.equal(unknownTotal?.etaSeconds, undefined)

    assert.equal(parseAria2RpcStatus(null), null)
    assert.equal(parseAria2RpcStatus('active'), null)
    assert.equal(parseAria2RpcStatus([]), null)
  })

  test('parseRcloneRcStats normalizes active, completed, missing totals, and invalid inputs', () => {
    assert.deepEqual(
      parseRcloneRcStats({
        bytes: 4096,
        totalBytes: 8192,
        speed: 1024,
        eta: 4,
        transfers: 2,
        totalTransfers: 5
      }),
      {
        phase: 'downloading',
        bytesDownloaded: 4096,
        totalBytes: 8192,
        speedBytesPerSec: 1024,
        etaSeconds: 4,
        percent: 50,
        currentItem: 2,
        totalItems: 5
      }
    )

    assert.equal(
      parseRcloneRcStats({
        bytes: 8192,
        totalBytes: 8192,
        speed: 0
      })?.phase,
      'completed'
    )

    // Still transferring when speed > 0 even if bytes reached totalBytes
    assert.equal(
      parseRcloneRcStats({
        bytes: 8192,
        totalBytes: 8192,
        speed: 100
      })?.phase,
      'downloading'
    )

    const noTotals = parseRcloneRcStats({ bytes: 512, speed: 64 })
    assert.equal(noTotals?.phase, 'downloading')
    assert.equal(noTotals?.percent, undefined)
    assert.equal(noTotals?.totalBytes, undefined)

    assert.equal(parseRcloneRcStats(undefined), null)
    assert.equal(parseRcloneRcStats([]), null)
  })

  test('parseYtDlpMetadataJson extracts video/audio options, playlist counts, thumbnails, and sanitized filenames', () => {
    const meta = parseYtDlpMetadataJson(
      JSON.stringify({
        title: 'Demo: Video / Test?*  ',
        thumbnails: [
          { url: 'https://cdn.example.com/small.jpg' },
          { url: 'https://cdn.example.com/hq.jpg' }
        ],
        duration: 125,
        entries: [{ id: '1' }, { id: '2' }],
        formats: [
          { vcodec: 'none', acodec: 'opus', filesize: 2_000_000 },
          { vcodec: 'avc1', acodec: 'none', height: 720, filesize: 10_000_000 },
          { vcodec: 'vp9', acodec: 'none', height: 1080, filesize_approx: 20_000_000 },
          { vcodec: 'avc1', acodec: 'mp4a', height: 720, filesize: 8_000_000 }
        ]
      })
    )

    assert.equal(meta.kind, 'smart-media')
    assert.equal(meta.category, 'video')
    assert.equal(meta.engine, 'video')
    assert.equal(meta.title, 'Demo: Video / Test?*')
    assert.equal(meta.thumbnailUrl, 'https://cdn.example.com/hq.jpg')
    assert.equal(meta.durationSec, 125)
    assert.equal(meta.itemCount, 2)
    assert.equal(meta.suggestedFileName, 'Demo_ Video _ Test__.mp4')
    assert.deepEqual(
      meta.formats.map((f) => f.label),
      ['1080p MP4', '720p MP4', 'Audio Only (MP3)', 'Audio Only (M4A)']
    )
    assert.equal(meta.formats[0].estimatedBytes, 22_000_000)
    assert.equal(meta.totalBytes, 22_000_000)

    // Audio-only source
    const audioOnly = parseYtDlpMetadataJson(
      JSON.stringify({
        fulltitle: 'Podcast Episode',
        vcodec: 'none',
        formats: [{ vcodec: 'none', acodec: 'mp3', filesize: 5_000_000 }]
      })
    )
    assert.equal(audioOnly.category, 'audio')
    assert.equal(audioOnly.contentType, 'audio/mpeg')
    assert.equal(audioOnly.suggestedFileName, 'Podcast Episode.mp3')
    assert.deepEqual(
      audioOnly.formats.map((f) => f.id),
      ['audio-mp3', 'audio-m4a']
    )

    // Fallback when formats array is empty
    const emptyFormats = parseYtDlpMetadataJson(JSON.stringify({}))
    assert.equal(emptyFormats.title, 'Media Download')
    assert.equal(emptyFormats.formats.length, 5)
    assert.throws(() => parseYtDlpMetadataJson('{bad json'))

    // Two-pass bestAudioBytes when audio format appears after video-only format
    const audioAfterVideo = parseYtDlpMetadataJson(
      JSON.stringify({
        title: 'Two Pass Test',
        formats: [
          { vcodec: 'avc1', acodec: 'none', height: 1080, filesize: 25_000_000 },
          { vcodec: 'none', acodec: 'opus', filesize: 3_000_000 }
        ]
      })
    )
    assert.equal(audioAfterVideo.formats[0]?.label, '1080p MP4')
    assert.equal(audioAfterVideo.formats[0]?.estimatedBytes, 28_000_000)
    assert.equal(audioAfterVideo.totalBytes, 28_000_000)
  })

  test('parseLuxMetadataJson extracts streams, playlists, audio type, and fallback formats', () => {
    const meta = parseLuxMetadataJson(
      JSON.stringify([
        {
          title: 'Part 1: Sample|Clip',
          type: 'video',
          streams: {
            sd: { id: 'sd', quality: '480p', ext: 'mp4', size: 1000 },
            hd: { id: 'hd', quality: '1080p', ext: 'mp4', size: 5000 }
          }
        },
        { title: 'Part 2' }
      ])
    )
    assert.equal(meta.kind, 'smart-media')
    assert.equal(meta.category, 'video')
    assert.equal(meta.itemCount, 2)
    assert.equal(meta.suggestedFileName, 'Part 1_ Sample_Clip.mp4')
    assert.deepEqual(
      meta.formats.map((f) => [f.id, f.resolution, f.estimatedBytes]),
      [
        ['lux:hd', '1080p', 5000],
        ['lux:sd', '480p', 1000]
      ]
    )
    assert.equal(meta.totalBytes, 5000)

    const fallbackAudio = parseLuxMetadataJson(JSON.stringify({ type: 'audio', title: 'Track' }))
    assert.equal(fallbackAudio.category, 'audio')
    assert.equal(fallbackAudio.suggestedFileName, 'Track.mp3')
    assert.equal(fallbackAudio.formats[0]?.id, 'default')
    assert.throws(() => parseLuxMetadataJson('not-json'))
  })
})

describe('errors.ts — sanitization & third-party branding scrubbing', () => {
  test('sanitizeEngineMessage scrubs all banned names and version/platform suffixes', () => {
    const samples = [
      'yt-dlp.exe exited with code 1',
      'Failed running yt_dlp or ytdlp',
      'spotdl-4.6.0-win32.exe crashed while fetching',
      'spot-dl failed',
      'N_m3u8DL-CLI_v3.0.2.exe timed out',
      'n-m3u8dl reported segment error',
      'lux.exe failed to fetch stream',
      'lux_0.24.1_windows_x86_64.zip extraction error',
      'gallery-dl returned exit code 2',
      'gallery_dl-1.32.21-py3-none-any.whl failed',
      'instaloader-4.16.1-py3-none-any.whl login error',
      'aria2c.exe RPC error on port 6800',
      'aria2 daemon closed unexpectedly',
      'aria2-1.37.0-win-64bit-build1.zip error',
      'rclone.exe failed to list remote',
      'ffmpeg.exe exited with status 1',
      'ffprobe.exe could not read stream'
    ]

    for (const sample of samples) {
      const cleaned = sanitizeEngineMessage(sample)
      assert.ok(cleaned.length > 0)
      for (const banned of BANNED_UI_TOOLS) {
        assert.equal(
          banned.test(cleaned),
          false,
          `Expected "${cleaned}" (from "${sample}") not to match ${banned}`
        )
      }
    }
  })

  test('sanitizeEngineMessage strips local engine/venv paths, Command failed headers, and stack frames', () => {
    const raw = [
      'Command failed: "C:\\Users\\test\\AppData\\Roaming\\VeloxGet\\engines\\yt-dlp.exe" --newline https://video.example.com/watch?v=123',
      'ERROR: Unable to connect via C:\\OpenSource-Downloaders\\04-Music-and-Audio-Downloaders\\spotdl-4.6.0-win32.exe or .venv\\Scripts\\gallery-dl.exe',
      '    at ChildProcess.exithandler (node:child_process:422:12)',
      '    at maybeClose (node:internal/child_process:1105:16)'
    ].join('\n')

    const cleaned = sanitizeEngineMessage(raw)
    assert.equal(cleaned.includes('Command failed:'), false)
    assert.equal(cleaned.includes('OpenSource-Downloaders'), false)
    assert.equal(cleaned.includes('.venv'), false)
    assert.equal(cleaned.includes('.exe'), false)
    assert.equal(cleaned.includes('ChildProcess.exithandler'), false)
    assert.ok(!cleaned.includes('yt-dlp'))
    assert.ok(!cleaned.includes('spotdl'))
    assert.ok(!cleaned.includes('gallery-dl'))

    // Command failed with no trailing detail falls back cleanly (with or without Error: prefix)
    assert.equal(
      sanitizeEngineMessage('Command failed: C:\\engines\\rclone.exe copy'),
      'VeloxGet couldn’t complete this media task. Try again.'
    )
    assert.equal(
      sanitizeEngineMessage('Error: Command failed: "C:\\Users\\foo\\engines\\spotdl-4.6.0-win32.exe" download'),
      'VeloxGet couldn’t complete this media task. Try again.'
    )

    // Preserves legitimate user path earlier on the same line as an engine path
    const sameLine =
      'Could not save C:\\Users\\foo\\Downloads\\luxury-tour.mp4 because C:\\Users\\foo\\AppData\\Roaming\\VeloxGet\\engines\\yt-dlp.exe failed'
    const cleanedSameLine = sanitizeEngineMessage(sameLine)
    assert.ok(cleanedSameLine.includes('C:\\Users\\foo\\Downloads\\luxury-tour.mp4'))
    assert.equal(/\byt[-_]?dlp\b/i.test(cleanedSameLine), false)
    assert.equal(cleanedSameLine.includes('engines'), false)
  })

  test('sanitizeEngineMessage preserves user URLs and ordinary words like luxury', () => {
    const withUrls =
      'Failed to reach https://example.com/yt-dlp/lux/ffmpeg/video.mp4 or rclone://myremote/aria2/folder via spotdl.exe'
    const cleanedUrl = sanitizeEngineMessage(withUrls)
    assert.ok(cleanedUrl.includes('https://example.com/yt-dlp/lux/ffmpeg/video.mp4'))
    assert.ok(cleanedUrl.includes('rclone://myremote/aria2/folder'))
    assert.equal(/\bspotdl\b/i.test(cleanedUrl), false)

    const ordinary = 'Saved luxury-hotel-tour.mp4 and deluxe_edition.zip cleanly'
    assert.equal(sanitizeEngineMessage(ordinary), ordinary)
  })

  test('describeError strips IPC wrapper and maps engine errors without third-party leaks', () => {
    const ipcWrapped = new Error(
      "Error invoking remote method 'probeUrl': Error: ERROR: [youtube] xyz: Sign in to confirm you're not a bot via yt-dlp.exe"
    )
    const msg = describeError(ipcWrapped)
    assert.equal(
      msg,
      'This media source requires sign-in or verification and can’t be downloaded directly.'
    )

    const http403 = describeError('yt-dlp.exe ERROR: HTTP Error 403: Forbidden')
    assert.equal(http403, 'VeloxGet couldn’t access this media source (HTTP 403).')

    const rateLimit = describeError('spotdl-4.6.0-win32.exe: 429 Too Many Requests')
    assert.equal(
      rateLimit,
      'The media source is rate-limiting requests (HTTP 429). Wait a moment and try again.'
    )

    assert.equal(
      sanitizeEngineMessage('Can Not Find ffmpeg In Current DIr or PATH'),
      'VeloxGet media processor component is not available.'
    )
    assert.equal(
      sanitizeEngineMessage(
        'Unhandled Exception: System.InvalidOperationException: Cannot read keys when either application does not have a console'
      ),
      'VeloxGet media processor component is not available.'
    )
    assert.equal(
      sanitizeEngineMessage(
        'ERROR: Could not find a version that satisfies the requirement requests>=2.11.0 (from versions: none)\nERROR: No matching distribution found for requests>=2.11.0'
      ),
      'VeloxGet could not install a required media component. Please check your internet connection.'
    )
  })
})

describe('shared smart-media state helpers', () => {
  test('applyDownloadUpdate and taskbarProgress support kind smart-media', () => {
    const block0: HttpBlockState = {
      kind: 'http',
      index: 0,
      rangeStart: 0,
      rangeEnd: 999,
      status: 'downloading',
      bytesDownloaded: 250,
      bytesByInterface: { a: 250 }
    }
    const baseState: SmartMediaDownloadUpdate['state'] = {
      kind: 'smart-media',
      category: 'video',
      engine: 'video',
      phase: 'downloading',
      id: 'sm-1',
      url: 'https://youtube.com/watch?v=test',
      fileName: 'test.mp4',
      destinationPath: 'C:\\Downloads\\test.mp4',
      totalBytes: 1000,
      bytesDownloaded: 250,
      speedBytesPerSec: 100,
      status: 'downloading',
      networks: [],
      streams: [],
      peakStreams: 0,
      totalBlocks: 1,
      blockSizeBytes: 0,
      startedAt: 1
    }

    const snap = applyDownloadUpdate(null, { seq: 1, state: baseState, blocks: [block0] })
    assert.equal(snap?.kind, 'smart-media')
    assert.equal(snap?.bytesDownloaded, 250)

    const next = applyDownloadUpdate(snap, {
      seq: 2,
      state: { ...baseState, phase: 'merging', bytesDownloaded: 1000 },
      blocks: [
        { ...block0, status: 'completed', bytesDownloaded: 1000, bytesByInterface: { a: 1000 } }
      ]
    })
    assert.equal(next?.kind, 'smart-media')
    if (next?.kind === 'smart-media') {
      assert.equal(next.phase, 'merging')
      assert.equal(next.blocks[0]?.status, 'completed')
    }

    assert.deepEqual(
      taskbarProgress([
        { kind: 'smart-media', status: 'downloading', totalBytes: 1000, bytesDownloaded: 250 }
      ]),
      { progress: 0.25, mode: 'normal' }
    )
  })
})

describe('probeRouter.ts — URL & Content-Type routing', () => {
  test('classifyUrlRoute preserves magnet, torrent, and nzb routes', () => {
    assert.deepEqual(classifyUrlRoute('magnet:?xt=urn:btih:0123456789abcdef'), {
      kind: 'torrent-magnet'
    })
    assert.deepEqual(classifyUrlRoute('C:\\Downloads\\ubuntu.torrent'), { kind: 'torrent-file' })
    assert.deepEqual(classifyUrlRoute('/tmp/linux.torrent'), { kind: 'torrent-file' })
    assert.deepEqual(classifyUrlRoute('C:\\Downloads\\release.nzb'), { kind: 'nzb-file' })
    assert.deepEqual(classifyUrlRoute('/tmp/release.nzb'), { kind: 'nzb-file' })
  })

  test('classifyUrlRoute routes smart-media protocols, extensions, and domains accurately', () => {
    assert.deepEqual(classifyUrlRoute('C:\\Downloads\\bundle.metalink'), {
      kind: 'smart-media',
      engine: 'aria2',
      category: 'stream'
    })
    assert.deepEqual(classifyUrlRoute('/tmp/bundle.meta4'), {
      kind: 'smart-media',
      engine: 'aria2',
      category: 'stream'
    })
    assert.deepEqual(classifyUrlRoute('https://mirrors.example.com/file.meta4?token=1'), {
      kind: 'smart-media',
      engine: 'aria2',
      category: 'stream'
    })
    assert.deepEqual(classifyUrlRoute('rclone://gdrive:Backups/movie.mkv'), {
      kind: 'smart-media',
      engine: 'cloud',
      category: 'cloud'
    })

    assert.deepEqual(classifyUrlRoute('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT'), {
      kind: 'smart-media',
      engine: 'music',
      category: 'audio'
    })
    assert.deepEqual(classifyUrlRoute('https://soundcloud.com/artist/track-name'), {
      kind: 'smart-media',
      engine: 'video',
      category: 'audio'
    })
    assert.deepEqual(classifyUrlRoute('https://on.soundcloud.com/abc123'), {
      kind: 'smart-media',
      engine: 'video',
      category: 'audio'
    })

    assert.deepEqual(classifyUrlRoute('https://cdn.example.com/live/master.m3u8?hd=1'), {
      kind: 'smart-media',
      engine: 'hls',
      category: 'stream'
    })
    assert.deepEqual(classifyUrlRoute('https://cdn.example.com/dash/manifest.mpd'), {
      kind: 'smart-media',
      engine: 'hls',
      category: 'stream'
    })

    for (const url of [
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://youtu.be/dQw4w9WgXcQ',
      'https://m.youtube.com/shorts/abc',
      'https://music.youtube.com/watch?v=xyz',
      'https://www.facebook.com/watch/?v=123',
      'https://fb.watch/xyz/',
      'https://www.tiktok.com/@user/video/123',
      'https://vm.tiktok.com/ZM123/',
      'https://x.com/user/status/123',
      'https://twitter.com/user/status/123',
      'https://vimeo.com/123456',
      'https://www.twitch.tv/videos/123456',
      'https://www.dailymotion.com/video/x123',
      'https://www.bilibili.com/video/BV1xx411c7mD',
      'https://www.instagram.com/reel/Cx12345/',
      'https://www.instagram.com/tv/Cy12345/'
    ]) {
      assert.deepEqual(classifyUrlRoute(url), {
        kind: 'smart-media',
        engine: 'video',
        category: 'video'
      })
    }

    for (const url of [
      'https://www.instagram.com/p/Cz12345/',
      'https://www.instagram.com/nasa/',
      'https://www.pinterest.com/pin/12345/',
      'https://pinterest.co.uk/pin/12345/',
      'https://pin.it/12345',
      'https://www.reddit.com/r/EarthPorn/comments/1abcde/mountain/',
      'https://www.pixiv.net/en/artworks/123456',
      'https://imgur.com/a/abc123',
      'https://imgur.com/gallery/xyz999',
      'https://www.deviantart.com/artist/art/work-123',
      'https://www.artstation.com/artwork/abc123'
    ]) {
      assert.deepEqual(classifyUrlRoute(url), {
        kind: 'smart-media',
        engine: 'gallery',
        category: 'gallery'
      })
    }
  })

  test('classifyUrlRoute falls back to http-inspect for direct HTTP files and non-matching hosts', () => {
    for (const url of [
      'https://releases.ubuntu.com/24.04/ubuntu-24.04-desktop-amd64.iso',
      'https://www.reddit.com/r/pics/',
      'https://i.imgur.com/abc123.png',
      'https://notyoutube.com/watch?v=123',
      'ftp://example.com/file.zip',
      'not a valid url'
    ]) {
      assert.deepEqual(classifyUrlRoute(url), { kind: 'http-inspect' })
    }
  })

  test('classifyContentTypeRoute detects HLS/DASH and Metalink content types and returns null otherwise', () => {
    const u = new URL('https://cdn.example.com/download?id=42')
    assert.deepEqual(classifyContentTypeRoute(u, 'application/vnd.apple.mpegurl'), {
      kind: 'smart-media',
      engine: 'hls',
      category: 'stream'
    })
    assert.deepEqual(classifyContentTypeRoute(u, 'application/x-mpegurl; charset=utf-8'), {
      kind: 'smart-media',
      engine: 'hls',
      category: 'stream'
    })
    assert.deepEqual(classifyContentTypeRoute(u, 'application/dash+xml'), {
      kind: 'smart-media',
      engine: 'hls',
      category: 'stream'
    })
    assert.deepEqual(classifyContentTypeRoute(u, 'application/metalink4+xml'), {
      kind: 'smart-media',
      engine: 'aria2',
      category: 'stream'
    })
    assert.deepEqual(classifyContentTypeRoute(u, 'application/metalink+xml; charset=UTF-8'), {
      kind: 'smart-media',
      engine: 'aria2',
      category: 'stream'
    })
    assert.equal(classifyContentTypeRoute(u, 'application/octet-stream'), null)
    assert.equal(classifyContentTypeRoute(u, 'video/mp4'), null)
    assert.equal(classifyContentTypeRoute(u, null), null)
    assert.equal(classifyContentTypeRoute(u, ''), null)
  })

  test('validateSmartMediaUrl blocks option-injection args and invalid rclone/protocol URLs', () => {
    assert.equal(
      validateSmartMediaUrl('video', 'https://youtube.com/watch?v=1'),
      'https://youtube.com/watch?v=1'
    )
    assert.equal(
      validateSmartMediaUrl('cloud', 'rclone://gdrive:backups/file.mkv'),
      'rclone://gdrive:backups/file.mkv'
    )
    assert.equal(
      validateSmartMediaUrl('aria2', 'C:\\Downloads\\bundle.metalink'),
      'C:\\Downloads\\bundle.metalink'
    )

    assert.throws(() => validateSmartMediaUrl('video', '-exec=calc'))
    assert.throws(() => validateSmartMediaUrl('video', ' --output=/tmp/x'))
    assert.throws(() => validateSmartMediaUrl('video', 'ftp://example.com/file.mp4'))
    assert.throws(() => validateSmartMediaUrl('cloud', 'rclone://-evil:path'))
    assert.throws(() => validateSmartMediaUrl('cloud', 'rclone://myremote'))
    assert.throws(() => validateSmartMediaUrl('cloud', 'rclone://bad remote:path'))
    assert.throws(() => validateSmartMediaUrl('aria2', 'relative/bundle.metalink'))
  })
})
