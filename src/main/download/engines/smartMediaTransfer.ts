import type { ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { networkInterfaces } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { sanitizeEngineMessage } from '../../../shared/errors'
import type { DownloadStatus, HttpStreamState } from '../../../shared/types'
import {
  ensureEngine,
  ensureEngineInvocation,
  killProcessTree,
  registerEngineDaemon,
  resolveEngineBinary,
  runHidden,
  spawnHidden
} from '../../engines/engineRegistry'
import {
  parseAria2RpcStatus,
  parseGalleryProgressLine,
  parseLuxProgressLine,
  parseM3u8ProgressLine,
  parseRcloneRcStats,
  parseSpotdlProgressLine,
  parseYtDlpProgressLine,
  type ParsedEngineProgress
} from '../../engines/parsers'
import { advanceBlock } from '../blockProgress'
import { validateSmartMediaUrl } from '../probeRouter'
import {
  delay,
  recomputeAggregates,
  type SmartMediaTransferTarget,
  type Transfer,
  type TransferHost
} from '../transfer'

const RPC_POLL_MS = 500
const RPC_STARTUP_TIMEOUT_MS = 10_000
const RPC_SHUTDOWN_TIMEOUT_MS = 500

async function getFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close((err) => {
        if (err) reject(err)
        else if (port > 0) resolve(port)
        else reject(new Error('Could not allocate a local port for media transfer.'))
      })
    })
  })
}

function sanitizeSaveName(raw: string, fallback = 'stream'): string {
  const cleaned = raw
    .replace(/\.(?:mp4|mkv|webm|mp3|m4a|m3u8|mpd|bin)$/i, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\p{Cc}/gu, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[. ]+|[. ]+$/g, '')
  return cleaned || fallback
}

function parseInstagramTarget(
  rawUrl: string
): { mode: 'shortcode'; arg: string } | { mode: 'profile'; arg: string } | null {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return null
  }
  const host = parsed.hostname.toLowerCase()
  if (host !== 'instagram.com' && !host.endsWith('.instagram.com')) return null

  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length === 0) return null

  if ((segments[0] === 'p' || segments[0] === 'reel' || segments[0] === 'tv') && segments[1]) {
    return { mode: 'shortcode', arg: `-${segments[1]}` }
  }
  if ((segments[1] === 'p' || segments[1] === 'reel' || segments[1] === 'tv') && segments[2]) {
    return { mode: 'shortcode', arg: `-${segments[2]}` }
  }

  const reserved = new Set([
    'explore',
    'accounts',
    'stories',
    'reel',
    'reels',
    'tv',
    'p',
    'direct',
    'about',
    'legal',
    'api',
    'developer'
  ])
  if (!reserved.has(segments[0].toLowerCase())) {
    return { mode: 'profile', arg: segments[0] }
  }
  return null
}

function parseRcloneUrl(rawUrl: string): { remoteName: string; remotePath: string; isDirHint: boolean } {
  const withoutScheme = rawUrl.replace(/^rclone:\/\//i, '')
  const colonIdx = withoutScheme.indexOf(':')
  if (colonIdx <= 0) {
    throw new Error('VeloxGet could not parse this cloud remote path.')
  }
  const remoteName = withoutScheme.slice(0, colonIdx).trim()
  const remotePath = withoutScheme.slice(colonIdx + 1).replace(/^\/+/, '')
  if (!remoteName || remoteName.startsWith('-') || /\s/.test(remoteName)) {
    throw new Error('VeloxGet could not identify the cloud remote name.')
  }
  return {
    remoteName,
    remotePath,
    isDirHint: remotePath === '' || remotePath.endsWith('/')
  }
}

export class SmartMediaTransfer implements Transfer {
  private worker: Promise<void> | null = null
  private stopped = false
  private activeChild: ChildProcess | null = null
  private activeDaemonShutdown: (() => Promise<void>) | null = null
  private activeController: AbortController | null = null

  // Monotonic byte tracking across streams (video + audio) and multi-item playlists/galleries.
  private streamOffsetBytes = 0
  private currentStreamBytes = 0
  private lastReportedBytes = 0
  private lastOutputFilePath?: string
  private lastItemIndex?: number

  constructor(
    private readonly runtime: SmartMediaTransferTarget,
    private readonly host: TransferHost
  ) {}

  reconcile(): void {
    if (this.stopped || this.runtime.state.status !== 'downloading') return
    const activeNetwork = this.selectActiveNetwork()
    if (!activeNetwork) {
      if (this.worker && this.activeController && !this.activeController.signal.aborted) {
        const stream = this.currentStream()
        if (stream && stream.status !== 'completed') {
          stream.status = 'pending'
          stream.speedBytesPerSec = 0
        }
        const block = this.runtime.blocks[0]
        if (block && block.status === 'downloading') {
          block.status = 'pending'
        }
        this.activeController.abort()
        void this.terminateActiveProcess()
        this.host.scheduleUpdate()
      }
      return
    }
    if (this.worker) {
      const stream = this.currentStream()
      if (stream && stream.interfaceId !== activeNetwork.id) {
        stream.interfaceId = activeNetwork.id
        if (this.runtime.blocks[0]) {
          this.runtime.blocks[0].interfaceId = activeNetwork.id
        }
        this.host.scheduleUpdate()
      }
      return
    }

    this.reset()
    const { state } = this.runtime
    state.streams = [
      {
        id: 1,
        interfaceId: activeNetwork.id,
        rangeStart: 0,
        rangeEnd: null,
        bytesDownloaded: 0,
        speedBytesPerSec: 0,
        status: 'downloading',
        currentBlockIndex: 0
      }
    ]
    state.peakStreams = Math.max(state.peakStreams, 1)
    if (this.runtime.blocks[0]) {
      this.runtime.blocks[0].status = 'downloading'
      this.runtime.blocks[0].interfaceId = activeNetwork.id
    }

    const controller = new AbortController()
    this.activeController = controller
    const signal = AbortSignal.any([controller.signal, this.runtime.stop.signal])

    this.worker = this.runEngine(signal).finally(() => {
      this.worker = null
      this.activeController = null
      this.activeChild = null
      this.activeDaemonShutdown = null
    })
    this.host.scheduleUpdate()
  }

  tick(): void {
    this.host.reconcile()
  }

  running(): Iterable<Promise<void>> {
    return this.worker ? [this.worker] : []
  }

  abort(): void {
    this.stopped = true
    this.activeController?.abort()
    void this.terminateActiveProcess()
  }

  reset(): void {
    this.stopped = false
    this.streamOffsetBytes = 0
    this.currentStreamBytes = 0
    this.lastReportedBytes = this.runtime.state.bytesDownloaded
    this.lastOutputFilePath = undefined
    this.lastItemIndex = undefined
  }

  wake(): void {
    this.host.reconcile()
  }

  systemResumed(): void {
    this.host.reconcile()
  }

  private selectActiveNetwork(): { id: string } | undefined {
    const { networks } = this.runtime.state
    return (
      networks.find((network) => network.enabled && network.status === 'on') ??
      networks.find((network) => network.enabled && network.status !== 'failed' && network.status !== 'offline' && network.status !== 'limit')
    )
  }

  private getOrFallbackNetworkId(): string | undefined {
    return this.selectActiveNetwork()?.id
  }

  private async terminateActiveProcess(): Promise<void> {
    const shutdown = this.activeDaemonShutdown
    const child = this.activeChild
    this.activeDaemonShutdown = null
    this.activeChild = null

    if (shutdown) {
      await Promise.race([
        shutdown().catch(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, RPC_SHUTDOWN_TIMEOUT_MS))
      ])
    }
    if (child?.pid && child.exitCode === null) {
      await killProcessTree(child.pid)
    }
  }

  private currentStream(): HttpStreamState | undefined {
    return this.runtime.state.streams[0]
  }

  private applyProgress(parsed: ParsedEngineProgress): void {
    const { state, blocks, meters } = this.runtime
    const block = blocks[0]
    if (!block) return

    const activeNetworkId = this.getOrFallbackNetworkId()
    if (!activeNetworkId) return
    const stream = this.currentStream()
    if (stream) {
      stream.interfaceId = activeNetworkId
    }
    block.interfaceId = activeNetworkId

    if (parsed.phase && parsed.phase !== 'completed') {
      state.phase = parsed.phase
    }
    if (parsed.currentItem !== undefined) {
      if (
        this.lastItemIndex !== undefined &&
        parsed.currentItem > this.lastItemIndex &&
        this.currentStreamBytes > 0
      ) {
        this.streamOffsetBytes += this.currentStreamBytes
        this.currentStreamBytes = 0
      }
      this.lastItemIndex = parsed.currentItem
      state.currentItem = parsed.currentItem
    }
    if (parsed.totalItems !== undefined) {
      state.totalItems = parsed.totalItems
    }
    if (parsed.outputFilePath && parsed.outputFilePath !== this.lastOutputFilePath) {
      if (this.lastOutputFilePath !== undefined && this.currentStreamBytes > 0) {
        this.streamOffsetBytes += this.currentStreamBytes
        this.currentStreamBytes = 0
      }
      this.lastOutputFilePath = parsed.outputFilePath
    }

    if (parsed.bytesDownloaded !== undefined) {
      if (parsed.bytesDownloaded < this.currentStreamBytes) {
        this.streamOffsetBytes += this.currentStreamBytes
      }
      this.currentStreamBytes = parsed.bytesDownloaded
      const cumulative = Math.max(
        this.lastReportedBytes,
        this.streamOffsetBytes + this.currentStreamBytes
      )
      const delta = Math.max(0, cumulative - this.lastReportedBytes)
      if (delta > 0) {
        this.lastReportedBytes += delta
        const gained = advanceBlock(block, activeNetworkId, this.lastReportedBytes)
        if (gained > 0) {
          meters.add(stream?.id ?? 1, activeNetworkId, gained)
          if (stream) stream.bytesDownloaded += gained
          this.host.limits.take(activeNetworkId, gained)
          recomputeAggregates(state, blocks)
        }
      }
    }

    if (parsed.totalBytes !== undefined && parsed.totalBytes > 0) {
      const candidateTotal = this.streamOffsetBytes + parsed.totalBytes
      if (state.totalBytes === 0 || candidateTotal > state.totalBytes) {
        state.totalBytes = Math.max(state.bytesDownloaded, candidateTotal)
      }
    }

    this.host.scheduleUpdate()
  }

  private async runLineProcess(
    command: string,
    args: string[],
    signal: AbortSignal,
    parseLine: (line: string) => ParsedEngineProgress | null,
    cwd?: string
  ): Promise<void> {
    if (signal.aborted) throw new Error('The operation was cancelled.')

    await new Promise<void>((resolve, reject) => {
      const child = spawnHidden(command, args, { cwd })
      this.activeChild = child

      const recentLines: string[] = []
      const pushLine = (line: string): void => {
        const trimmed = line.trim()
        if (!trimmed) return
        recentLines.push(trimmed)
        if (recentLines.length > 15) recentLines.shift()
      }

      const handleLine = (line: string): void => {
        pushLine(line)
        const parsed = parseLine(line)
        if (parsed) this.applyProgress(parsed)
      }

      const stdoutRl = child.stdout ? createInterface({ input: child.stdout }) : null
      const stderrRl = child.stderr ? createInterface({ input: child.stderr }) : null
      stdoutRl?.on('line', handleLine)
      stderrRl?.on('line', handleLine)

      let settled = false
      const cleanup = (): void => {
        signal.removeEventListener('abort', onAbort)
        stdoutRl?.close()
        stderrRl?.close()
        if (this.activeChild === child) this.activeChild = null
      }

      const onAbort = (): void => {
        if (child.pid && child.exitCode === null) {
          void killProcessTree(child.pid)
        }
      }
      signal.addEventListener('abort', onAbort, { once: true })

      child.once('error', (err) => {
        if (settled) return
        settled = true
        cleanup()
        reject(new Error(sanitizeEngineMessage(err.message)))
      })

      child.once('close', (code) => {
        if (settled) return
        settled = true
        cleanup()
        if (signal.aborted) {
          resolve()
          return
        }
        if (code === 0) {
          resolve()
          return
        }
        const rawError =
          recentLines.findLast((l) => /^ERROR:/i.test(l)) ??
          recentLines.findLast((l) => /error|failed|exception|unable|forbidden|unavailable/i.test(l)) ??
          recentLines.at(-1) ??
          `Media task exited with code ${code ?? 1}.`
        const err = new Error(sanitizeEngineMessage(rawError)) as Error & { rawMessage?: string }
        err.rawMessage = recentLines.join('\n')
        reject(err)
      })
    })
  }

  private async runEngine(signal: AbortSignal): Promise<void> {
    const { state, requestPayload, file } = this.runtime
    const stagingDir = file.path
    state.phase = 'downloading'
    this.host.scheduleUpdate()

    try {
      validateSmartMediaUrl(requestPayload.engine, requestPayload.url)
      switch (requestPayload.engine) {
        case 'video':
          await this.runVideoEngine(stagingDir, signal)
          break
        case 'music':
          await this.runMusicEngine(stagingDir, signal)
          break
        case 'hls':
          await this.runHlsEngine(stagingDir, signal)
          break
        case 'gallery':
          await this.runGalleryEngine(stagingDir, signal)
          break
        case 'aria2':
          await this.runAria2Engine(stagingDir, signal)
          break
        case 'cloud':
          await this.runCloudEngine(stagingDir, signal)
          break
      }

      if (signal.aborted || this.stopped || (state.status as DownloadStatus) !== 'downloading') {
        return
      }

      const finalDiskSize = await file.size().catch(() => -1)
      const finalBytes = Math.max(state.bytesDownloaded, finalDiskSize > 0 ? finalDiskSize : 0)
      const block = this.runtime.blocks[0]
      if (block) {
        const activeNetworkId = this.getOrFallbackNetworkId()
        if (activeNetworkId && finalBytes > block.bytesDownloaded) {
          const gained = advanceBlock(block, activeNetworkId, finalBytes)
          if (gained > 0) {
            this.runtime.meters.add(1, activeNetworkId, gained)
            const stream = this.currentStream()
            if (stream) stream.bytesDownloaded += gained
          }
        }
        block.status = 'completed'
      }

      recomputeAggregates(state, this.runtime.blocks)
      if (finalBytes > 0) {
        state.totalBytes = finalBytes
        state.bytesDownloaded = finalBytes
      }
      state.phase = 'completed'
      const stream = this.currentStream()
      if (stream) stream.status = 'completed'
      this.host.scheduleUpdate()
    } catch (error) {
      if (signal.aborted || this.stopped || (state.status as DownloadStatus) !== 'downloading') {
        return
      }
      const message = sanitizeEngineMessage(error instanceof Error ? error.message : String(error))
      this.host.failDownload(message, false, error)
    }
  }

  private async runVideoEngine(stagingDir: string, signal: AbortSignal): Promise<void> {
    const { requestPayload } = this.runtime
    const rawFfmpegPath =
      (await resolveEngineBinary('ffmpeg')) ??
      (await ensureEngine('ffmpeg', { signal }).catch(() => null))
    let ffmpegPath: string | null = rawFfmpegPath
    if (ffmpegPath) {
      try {
        const ffRes = await runHidden(ffmpegPath, ['-version'], { timeoutMs: 5_000, signal })
        if (ffRes.exitCode !== 0) ffmpegPath = null
      } catch {
        ffmpegPath = null
      }
    }
    if (signal.aborted) throw new Error('The operation was cancelled.')

    const parsedYtUrl = (() => {
      try {
        return new URL(requestPayload.url)
      } catch {
        return null
      }
    })()
    const isWatchUrl = Boolean(parsedYtUrl?.searchParams.get('v'))

    const activeNet = this.selectActiveNetwork()
    const isVirtualSwitch = activeNet ? /vethernet|wsl|docker|virtual|vmware|vbox/i.test(activeNet.id) : false
    const sourceIpv4 =
      activeNet && !isVirtualSwitch
        ? networkInterfaces()[activeNet.id]?.find(
            (a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')
          )?.address
        : undefined

    const formatId = requestPayload.formatId
    const isLuxFormat = formatId?.startsWith('lux:') ?? false
    let primaryErr: unknown = null

    if (!isLuxFormat) {
      try {
        const ytDlpPath = await ensureEngine('yt-dlp', { signal })
        const args: string[] = [
          '--newline',
          '--no-colors',
          '--continue',
          '--no-overwrites',
          ...(isWatchUrl ? ['--no-playlist'] : ['--playlist-items', '1:50']),
          '--js-runtimes',
          'node',
          '--progress-template',
          'download:VELOX_PROGRESS:%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(info.playlist_index)s|%(info.n_entries)s',
          '-o',
          join(stagingDir, '%(title).180B.%(ext)s')
        ]

        if (ffmpegPath) {
          args.push('--ffmpeg-location', dirname(ffmpegPath))
        }

        if (formatId === 'audio-mp3' || (!formatId && requestPayload.mediaKind === 'audio')) {
          if (ffmpegPath) {
            args.push('-x', '--audio-format', 'mp3')
          } else {
            args.push('-f', 'bestaudio[ext=m4a]/bestaudio/best')
          }
        } else if (formatId === 'audio-m4a') {
          if (ffmpegPath) {
            args.push('-x', '--audio-format', 'm4a')
          } else {
            args.push('-f', 'bestaudio[ext=m4a]/bestaudio/best')
          }
        } else if (formatId) {
          if (ffmpegPath) {
            args.push('-f', formatId, '--merge-output-format', 'mp4')
          } else {
            const heightMatch = /height<=(\d+)/.exec(formatId)
            const h = heightMatch ? heightMatch[1] : '1080'
            args.push('-f', `best[ext=mp4][height<=${h}]/best[height<=${h}]/best`)
          }
        } else if (ffmpegPath) {
          args.push('-f', 'bestvideo+bestaudio/best', '--merge-output-format', 'mp4')
        } else {
          args.push('-f', 'best[ext=mp4]/best')
        }

        args.push('--', requestPayload.url)
        const runArgs = sourceIpv4 ? ['--source-address', sourceIpv4, ...args] : args
        try {
          await this.runLineProcess(ytDlpPath, runArgs, signal, parseYtDlpProgressLine, stagingDir)
        } catch (ytErr) {
          if (signal.aborted) throw ytErr
          const rawMsg = (ytErr as { rawMessage?: string })?.rawMessage ?? ''
          const ytMsg = `${rawMsg}\n${ytErr instanceof Error ? ytErr.message : String(ytErr)}`
          const needsNoCert = /certificate|ssl|secure connection|tls|issuer/i.test(ytMsg)
          const retryArgs = [
            ...(needsNoCert ? ['--no-check-certificates'] : []),
            ...args
          ]
          if (needsNoCert || sourceIpv4) {
            await this.runLineProcess(
              ytDlpPath,
              retryArgs,
              signal,
              parseYtDlpProgressLine,
              stagingDir
            )
          } else {
            throw ytErr
          }
        }
        return
      } catch (err) {
        if (signal.aborted) throw err
        primaryErr = err
      }
    }

    const luxPath = isLuxFormat
      ? await ensureEngine('lux', { signal })
      : await ensureEngine('lux', { signal }).catch(() => null)
    if (!luxPath) throw primaryErr

    const luxArgs: string[] = ['-o', stagingDir, '-C']
    const rawLuxFormat = isLuxFormat ? formatId!.slice('lux:'.length) : formatId
    if (
      rawLuxFormat &&
      rawLuxFormat !== 'default' &&
      !rawLuxFormat.startsWith('bestvideo') &&
      !rawLuxFormat.startsWith('audio-')
    ) {
      luxArgs.push('-f', rawLuxFormat)
    }
    luxArgs.push('--', requestPayload.url)
    await this.runLineProcess(luxPath, luxArgs, signal, parseLuxProgressLine, stagingDir)
  }

  private async runMusicEngine(stagingDir: string, signal: AbortSignal): Promise<void> {
    const { requestPayload } = this.runtime
    const spotdlPath = await ensureEngine('spotdl', { signal })
    const ffmpegPath = await ensureEngine('ffmpeg', { signal })
    const format = requestPayload.formatId === 'm4a-best' ? 'm4a' : 'mp3'

    const args = [
      'download',
      '--output',
      join(stagingDir, '{artists} - {title}.{output-ext}'),
      '--ffmpeg',
      ffmpegPath,
      '--format',
      format,
      '--simple-tui',
      '--',
      requestPayload.url
    ]
    await this.runLineProcess(spotdlPath, args, signal, parseSpotdlProgressLine, stagingDir)
  }

  private async runHlsEngine(stagingDir: string, signal: AbortSignal): Promise<void> {
    const { requestPayload, state } = this.runtime
    await ensureEngine('ffmpeg', { signal })
    const m3u8Path = await ensureEngine('n_m3u8dl', { signal })
    const saveName = sanitizeSaveName(
      requestPayload.title || requestPayload.suggestedFileName || state.fileName
    )
    const args = [
      requestPayload.url,
      '--workDir',
      stagingDir,
      '--saveName',
      saveName,
      '--enableDelAfterDone',
      '--disableDateInfo',
      '--noProxy'
    ]
    await this.runLineProcess(m3u8Path, args, signal, parseM3u8ProgressLine, stagingDir)
  }

  private async runGalleryEngine(stagingDir: string, signal: AbortSignal): Promise<void> {
    const { requestPayload } = this.runtime
    const igTarget = parseInstagramTarget(requestPayload.url)

    if (igTarget) {
      try {
        const instaloaderInv = await ensureEngineInvocation('instaloader', { signal })
        const args = [
          ...instaloaderInv.prefixArgs,
          '--dirname-pattern',
          stagingDir,
          '--no-video-thumbnails',
          '--no-metadata-json',
          '--no-compress-json',
          ...(igTarget.mode === 'shortcode'
            ? ['--filename-pattern', '{shortcode}_{date_utc}']
            : []),
          '--',
          igTarget.arg
        ]
        await this.runLineProcess(
          instaloaderInv.command,
          args,
          signal,
          parseGalleryProgressLine,
          stagingDir
        )
        return
      } catch (igErr) {
        if (signal.aborted) throw igErr
        // Fall through to gallery-dl if instaloader fails.
      }
    }

    const galleryDlInv = await ensureEngineInvocation('gallery-dl', { signal })
    await this.runLineProcess(
      galleryDlInv.command,
      [...galleryDlInv.prefixArgs, '-D', stagingDir, '--', requestPayload.url],
      signal,
      parseGalleryProgressLine,
      stagingDir
    )
  }

  private async runAria2Engine(stagingDir: string, signal: AbortSignal): Promise<void> {
    const { requestPayload } = this.runtime
    const aria2Path = await ensureEngine('aria2c', { signal })
    const port = await getFreePort()
    const secret = randomBytes(16).toString('hex')
    const endpoint = `http://127.0.0.1:${port}/jsonrpc`
    const rawUrl = requestPayload.url.trim()
    const isLocalMetalink = isAbsolute(rawUrl) && /\.(?:metalink|meta4)$/i.test(rawUrl)
    const activeNetworkId = this.selectActiveNetwork()?.id
    const proxy = activeNetworkId ? this.host.getProxyForInterface?.(activeNetworkId) : undefined

    const callRpc = async <T>(method: string, params: unknown[]): Promise<T> => {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 'velox',
          method,
          params: [`token:${secret}`, ...params]
        }),
        signal
      })
      const payload = (await response.json()) as {
        result?: T
        error?: { message?: string }
      }
      if (!response.ok || payload.error) {
        throw new Error(sanitizeEngineMessage(payload.error?.message || `HTTP ${response.status}`))
      }
      return payload.result as T
    }

    const shutdownRpc = async (): Promise<void> => {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), RPC_SHUTDOWN_TIMEOUT_MS)
      try {
        await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'velox-quit',
            method: 'aria2.forceShutdown',
            params: [`token:${secret}`]
          }),
          signal: ctrl.signal
        })
      } catch {
        // Ignore shutdown errors.
      } finally {
        clearTimeout(timer)
      }
    }

    const aria2Args = [
      '--enable-rpc=true',
      '--rpc-listen-all=false',
      `--rpc-listen-port=${port}`,
      `--rpc-secret=${secret}`,
      `--dir=${stagingDir}`,
      '--continue=true',
      `--follow-metalink=${isLocalMetalink ? 'true' : 'mem'}`,
      '--no-proxy=127.0.0.1,localhost',
      '--summary-interval=1',
      '--quiet=true'
    ]
    if (
      proxy?.enabled &&
      (proxy.type === 'http' || proxy.type === 'https') &&
      proxy.host.trim() &&
      proxy.port > 0
    ) {
      aria2Args.push(`--all-proxy=${proxy.type}://${proxy.host.trim()}:${proxy.port}`)
      if (proxy.username) aria2Args.push(`--all-proxy-user=${proxy.username}`)
      if (proxy.password) aria2Args.push(`--all-proxy-passwd=${proxy.password}`)
    }

    const child = spawnHidden(aria2Path, aria2Args, { cwd: stagingDir, killDaemon: shutdownRpc })
    this.activeChild = child
    this.activeDaemonShutdown = shutdownRpc
    if (child.pid) registerEngineDaemon(child.pid, shutdownRpc)

    let childError: Error | null = null
    let childExited = false
    const onChildError = (err: Error): void => {
      childError = new Error(sanitizeEngineMessage(err.message))
    }
    const onChildClose = (code: number | null): void => {
      childExited = true
      if (code && code !== 0 && !childError) {
        childError = new Error(`VeloxGet Media Engine exited with code ${code}.`)
      }
    }
    child.once('error', onChildError)
    child.once('close', onChildClose)

    const onAbort = (): void => {
      void this.terminateActiveProcess()
    }
    signal.addEventListener('abort', onAbort, { once: true })

    try {
      // Wait for RPC server readiness.
      const deadline = Date.now() + RPC_STARTUP_TIMEOUT_MS
      while (true) {
        if (signal.aborted) throw new Error('The operation was cancelled.')
        if (childError) throw childError
        if (childExited) throw new Error('VeloxGet could not start the multi-mirror transfer engine.')
        try {
          await callRpc('aria2.getVersion', [])
          break
        } catch {
          if (Date.now() >= deadline) {
            throw new Error('VeloxGet timed out waiting for the transfer engine.')
          }
          await delay(100, signal)
        }
      }

      let trackedGids: string[]
      if (isLocalMetalink) {
        const metalinkB64 = (await readFile(rawUrl)).toString('base64')
        const gids = await callRpc<string[]>('aria2.addMetalink', [metalinkB64])
        trackedGids = Array.isArray(gids) ? gids : []
      } else {
        const gid = await callRpc<string>('aria2.addUri', [[rawUrl]])
        trackedGids = gid ? [gid] : []
      }

      if (trackedGids.length === 0) {
        throw new Error('VeloxGet could not queue any files from this metalink source.')
      }

      while (!signal.aborted) {
        if (childExited) {
          throw childError ?? new Error('VeloxGet Media Engine stopped unexpectedly.')
        }
        let statuses: Record<string, unknown>[]
        try {
          statuses = await Promise.all(
            trackedGids.map((gid) =>
              callRpc<Record<string, unknown>>('aria2.tellStatus', [gid])
            )
          )
        } catch (err) {
          if (childExited) {
            throw childError ?? new Error('VeloxGet Media Engine stopped unexpectedly.')
          }
          throw err
        }

        const nextGids: string[] = []
        let followedChanged = false
        let sumDownloaded = 0
        let sumTotal = 0
        let sumSpeed = 0
        let allComplete = true

        for (let i = 0; i < statuses.length; i += 1) {
          const st = statuses[i]
          const followedBy = Array.isArray(st.followedBy)
            ? st.followedBy.filter((g): g is string => typeof g === 'string' && g.length > 0)
            : []
          if (followedBy.length > 0) {
            nextGids.push(...followedBy)
            followedChanged = true
            allComplete = false
            continue
          }

          nextGids.push(trackedGids[i])
          const rpcStatus = typeof st.status === 'string' ? st.status : ''
          if (rpcStatus === 'error') {
            const errMsg =
              typeof st.errorMessage === 'string' && st.errorMessage
                ? st.errorMessage
                : 'Transfer failed.'
            throw new Error(sanitizeEngineMessage(errMsg))
          }
          if (rpcStatus !== 'complete') {
            allComplete = false
          }

          const parsed = parseAria2RpcStatus(st)
          if (parsed) {
            sumDownloaded += parsed.bytesDownloaded ?? 0
            sumTotal += parsed.totalBytes ?? 0
            sumSpeed += parsed.speedBytesPerSec ?? 0
          }
        }

        if (followedChanged) {
          trackedGids = nextGids
          // Do not carry the parent metalink descriptor's byte count into streamOffsetBytes.
          this.currentStreamBytes = 0
        } else {
          this.applyProgress({
            phase: allComplete ? 'completed' : 'downloading',
            bytesDownloaded: sumDownloaded,
            totalBytes: sumTotal > 0 ? sumTotal : undefined,
            speedBytesPerSec: sumSpeed,
            totalItems: trackedGids.length > 1 ? trackedGids.length : undefined
          })
          if (allComplete) break
        }

        await delay(RPC_POLL_MS, signal)
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      child.off('error', onChildError)
      child.off('close', onChildClose)
      await this.terminateActiveProcess()
    }
  }

  private async runCloudEngine(stagingDir: string, signal: AbortSignal): Promise<void> {
    const { requestPayload } = this.runtime
    const rclonePath = await ensureEngine('rclone', { signal })
    const { remoteName, remotePath, isDirHint } = parseRcloneUrl(requestPayload.url)
    const port = await getFreePort()
    const rcUser = 'velox'
    const rcPass = randomBytes(16).toString('hex')
    const authHeader = `Basic ${Buffer.from(`${rcUser}:${rcPass}`).toString('base64')}`
    const baseUrl = `http://127.0.0.1:${port}`

    const callRc = async <T>(path: string, body: Record<string, unknown> = {}): Promise<T> => {
      const response = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: authHeader
        },
        body: JSON.stringify(body),
        signal
      })
      const text = await response.text()
      let parsed: Record<string, unknown> = {}
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {}
      } catch {
        parsed = {}
      }
      if (!response.ok || typeof parsed.error === 'string') {
        const msg = typeof parsed.error === 'string' ? parsed.error : `HTTP ${response.status}`
        throw new Error(sanitizeEngineMessage(msg))
      }
      return parsed as T
    }

    const shutdownRc = async (): Promise<void> => {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), RPC_SHUTDOWN_TIMEOUT_MS)
      try {
        await fetch(`${baseUrl}/core/quit`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: authHeader
          },
          body: '{}',
          signal: ctrl.signal
        })
      } catch {
        // Ignore shutdown errors.
      } finally {
        clearTimeout(timer)
      }
    }

    const child = spawnHidden(
      rclonePath,
      ['rcd', `--rc-addr=127.0.0.1:${port}`, `--rc-user=${rcUser}`, `--rc-pass=${rcPass}`],
      { cwd: stagingDir, killDaemon: shutdownRc }
    )
    this.activeChild = child
    this.activeDaemonShutdown = shutdownRc
    if (child.pid) registerEngineDaemon(child.pid, shutdownRc)

    let childError: Error | null = null
    let childExited = false
    const onChildError = (err: Error): void => {
      childError = new Error(sanitizeEngineMessage(err.message))
    }
    const onChildClose = (code: number | null): void => {
      childExited = true
      if (code && code !== 0 && !childError) {
        childError = new Error(`VeloxGet Media Engine exited with code ${code}.`)
      }
    }
    child.once('error', onChildError)
    child.once('close', onChildClose)

    const onAbort = (): void => {
      void this.terminateActiveProcess()
    }
    signal.addEventListener('abort', onAbort, { once: true })

    try {
      const deadline = Date.now() + RPC_STARTUP_TIMEOUT_MS
      while (true) {
        if (signal.aborted) throw new Error('The operation was cancelled.')
        if (childError) throw childError
        if (childExited) throw new Error('VeloxGet could not start the cloud transfer engine.')
        try {
          await callRc('/rc/noop', {})
          break
        } catch {
          if (Date.now() >= deadline) {
            throw new Error('VeloxGet timed out waiting for the cloud transfer engine.')
          }
          await delay(100, signal)
        }
      }

      let useSyncCopy = isDirHint
      if (!useSyncCopy) {
        try {
          const statRes = await callRc<{ item?: { IsDir?: boolean } }>('/operations/stat', {
            fs: `${remoteName}:`,
            remote: remotePath
          })
          if (statRes.item?.IsDir === true) {
            useSyncCopy = true
          }
        } catch {
          // Proceed with copyfile if stat is unavailable for this backend.
        }
      }

      const jobRes = useSyncCopy
        ? await callRc<{ jobid: number }>('/sync/copy', {
            srcFs: `${remoteName}:${remotePath}`,
            dstFs: stagingDir,
            _async: true
          })
        : await callRc<{ jobid: number }>('/operations/copyfile', {
            srcFs: `${remoteName}:`,
            srcRemote: remotePath,
            dstFs: stagingDir,
            dstRemote: basename(remotePath) || 'download',
            _async: true
          })

      const jobid = jobRes.jobid
      if (typeof jobid !== 'number') {
        throw new Error('VeloxGet could not start the cloud copy job.')
      }

      while (!signal.aborted) {
        if (childExited) {
          throw childError ?? new Error('VeloxGet Media Engine stopped unexpectedly.')
        }
        let stats: Record<string, unknown>
        let jobStatus: { finished?: boolean; success?: boolean; error?: string }
        try {
          ;[stats, jobStatus] = await Promise.all([
            callRc<Record<string, unknown>>('/core/stats', { group: `job/${jobid}` }).catch(() =>
              callRc<Record<string, unknown>>('/core/stats', {}).catch(() => ({}))
            ),
            callRc<{ finished?: boolean; success?: boolean; error?: string }>('/job/status', {
              jobid
            })
          ])
        } catch (err) {
          if (childExited) {
            throw childError ?? new Error('VeloxGet Media Engine stopped unexpectedly.')
          }
          throw err
        }

        if (jobStatus.finished && (jobStatus.success === false || jobStatus.error)) {
          throw new Error(sanitizeEngineMessage(jobStatus.error || 'Cloud transfer failed.'))
        }

        const parsed = parseRcloneRcStats(stats)
        if (parsed) {
          this.applyProgress({
            ...parsed,
            phase: jobStatus.finished ? 'completed' : 'downloading'
          })
        }

        if (jobStatus.finished) {
          break
        }

        await delay(RPC_POLL_MS, signal)
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      child.off('error', onChildError)
      child.off('close', onChildClose)
      await this.terminateActiveProcess()
    }
  }
}
