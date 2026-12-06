import { app } from 'electron'
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  rename,
  rm,
  unlink,
  writeFile
} from 'node:fs/promises'
import { basename, delimiter, join } from 'node:path'
import { sanitizeEngineMessage } from '../../shared/errors'

export type EngineId =
  | 'yt-dlp'
  | 'lux'
  | 'n_m3u8dl'
  | 'spotdl'
  | 'gallery-dl'
  | 'instaloader'
  | 'aria2c'
  | 'rclone'
  | 'ffmpeg'

export interface EngineStatus {
  id: EngineId
  available: boolean
  path: string | null
  source: 'bundled' | 'path' | 'venv' | 'missing'
}

export interface EnsureEngineOptions {
  enginesDir?: string
  sourceDir?: string
  allowDownloadFfmpeg?: boolean
  signal?: AbortSignal
}

export interface EngineInvocation {
  command: string
  prefixArgs: string[]
}

export interface SpawnHiddenOptions extends Omit<SpawnOptions, 'windowsHide' | 'stdio'> {
  enginesDir?: string
  killDaemon?: () => Promise<void>
}

export interface RunHiddenOptions {
  timeoutMs?: number
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
  cwd?: string
  enginesDir?: string
}

export interface RunHiddenResult {
  stdout: string
  stderr: string
  exitCode: number
}

interface TrackedProcess {
  pid: number
  killDaemon?: () => Promise<void>
}

const DEFAULT_SOURCE_ENGINES_DIR = 'G:\\OpenSource-Downloaders'
const DEFAULT_FFMPEG_URL = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'
const ALL_ENGINE_IDS: readonly EngineId[] = [
  'yt-dlp',
  'lux',
  'n_m3u8dl',
  'spotdl',
  'gallery-dl',
  'instaloader',
  'aria2c',
  'rclone',
  'ffmpeg'
]

const BUNDLED_EXE_SPEC: Partial<
  Record<EngineId, { targetName: string; sourceRelPath: string }>
> = {
  'yt-dlp': {
    targetName: 'yt-dlp.exe',
    sourceRelPath: join('02-Video-and-Media-Downloaders', 'yt-dlp.exe')
  },
  n_m3u8dl: {
    targetName: 'N_m3u8DL-CLI_v3.0.2.exe',
    sourceRelPath: join('02-Video-and-Media-Downloaders', 'N_m3u8DL-CLI_v3.0.2.exe')
  },
  spotdl: {
    targetName: 'spotdl-4.6.0-win32.exe',
    sourceRelPath: join('04-Music-and-Audio-Downloaders', 'spotdl-4.6.0-win32.exe')
  }
}

const ZIP_ENGINE_SPEC: Partial<
  Record<EngineId, { targetName: string; sourceRelPath: string }>
> = {
  lux: {
    targetName: 'lux.exe',
    sourceRelPath: join('02-Video-and-Media-Downloaders', 'lux_0.24.1_Windows_x86_64.zip')
  },
  aria2c: {
    targetName: 'aria2c.exe',
    sourceRelPath: join('06-CLI-and-Cloud-Engines', 'aria2-1.37.0-win-64bit-build1.zip')
  },
  rclone: {
    targetName: 'rclone.exe',
    sourceRelPath: join('06-CLI-and-Cloud-Engines', 'rclone-v1.76.0-windows-amd64.zip')
  }
}

const WHEEL_REL_PATHS = {
  galleryDl: join('03-Image-and-Gallery-Downloaders', 'gallery_dl-1.32.21-py3-none-any.whl'),
  instaloader: join('03-Image-and-Gallery-Downloaders', 'instaloader-4.16.1-py3-none-any.whl')
}

interface EnsureLockEntry {
  promise: Promise<string>
  controller: AbortController
  activeWaiters: number
  settled: boolean
  releaseWaiter: () => void
}

const activeChildPids = new Map<number, TrackedProcess>()
const ensureLocks = new Map<string, EnsureLockEntry>()

export function getEnginesDir(overrideDir?: string): string {
  return overrideDir ?? process.env.VELOXGET_ENGINES_DIR ?? join(app.getPath('userData'), 'engines')
}

export function getSourceEnginesDir(overrideDir?: string): string {
  return overrideDir ?? process.env.VELOXGET_SOURCE_ENGINES_DIR ?? DEFAULT_SOURCE_ENGINES_DIR
}

function buildEngineEnv(enginesDir: string, extraEnv?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...process.env, ...extraEnv }
  const existingPath = merged.PATH ?? merged.Path ?? ''
  const nextPath = existingPath ? `${enginesDir}${delimiter}${existingPath}` : enginesDir
  delete merged.Path
  merged.PATH = nextPath
  return merged
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    const info = await lstat(targetPath)
    return info.isFile() || info.isSymbolicLink()
  } catch {
    return false
  }
}

function getVenvPaths(enginesDir: string): {
  venvDir: string
  pythonExe: string
  galleryDlExe: string
  instaloaderExe: string
} {
  const venvDir = join(enginesDir, '.venv')
  const isWin = process.platform === 'win32'
  const scriptsDir = join(venvDir, isWin ? 'Scripts' : 'bin')
  return {
    venvDir,
    pythonExe: join(scriptsDir, isWin ? 'python.exe' : 'python'),
    galleryDlExe: join(scriptsDir, isWin ? 'gallery-dl.exe' : 'gallery-dl'),
    instaloaderExe: join(scriptsDir, isWin ? 'instaloader.exe' : 'instaloader')
  }
}

export function registerEngineDaemon(pid: number, killDaemon: () => Promise<void>): void {
  const existing = activeChildPids.get(pid)
  if (existing) {
    existing.killDaemon = killDaemon
  } else {
    activeChildPids.set(pid, { pid, killDaemon })
  }
}

export function spawnHidden(
  command: string,
  args: string[],
  options?: SpawnHiddenOptions
): ChildProcess {
  const enginesDir = getEnginesDir(options?.enginesDir)
  const spawnOptions: SpawnOptions = {
    ...options,
    env: buildEngineEnv(enginesDir, options?.env),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  }
  delete (spawnOptions as SpawnHiddenOptions).enginesDir
  delete (spawnOptions as SpawnHiddenOptions).killDaemon

  const child = spawn(command, args, spawnOptions)
  const pid = child.pid
  if (typeof pid === 'number' && pid > 0) {
    activeChildPids.set(pid, { pid, killDaemon: options?.killDaemon })
    const cleanup = (): void => {
      activeChildPids.delete(pid)
    }
    child.once('exit', cleanup)
    child.once('close', cleanup)
    child.once('error', cleanup)
  }
  return child
}

export async function killProcessTree(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return

  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      })
      killer.once('close', () => resolve())
      killer.once('error', () => {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          // Process already exited.
        }
        resolve()
      })
    })
    return
  }

  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    // Process already exited.
  }
}

export async function cleanupAllEngineProcesses(): Promise<void> {
  const entries = Array.from(activeChildPids.values())
  if (entries.length === 0) return

  await Promise.allSettled(
    entries.map(async (entry) => {
      if (!entry.killDaemon) return
      await Promise.race([
        entry.killDaemon().catch(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, 600))
      ])
    })
  )

  const remainingPids = Array.from(activeChildPids.keys())
  await Promise.allSettled(remainingPids.map((pid) => killProcessTree(pid)))
  activeChildPids.clear()
}

async function execHiddenInternal(
  command: string,
  args: string[],
  options: RunHiddenOptions & { allowNonZeroExit?: boolean } = {}
): Promise<RunHiddenResult> {
  if (options.signal?.aborted) {
    throw new Error('The operation was cancelled.')
  }

  return await new Promise<RunHiddenResult>((resolve, reject) => {
    const child = spawnHidden(command, args, {
      env: options.env,
      cwd: options.cwd,
      enginesDir: options.enginesDir
    })

    let stdout = ''
    let stderr = ''
    let settled = false
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined

    const finishError = (err: Error): void => {
      if (settled) return
      settled = true
      if (timeoutHandle) clearTimeout(timeoutHandle)
      options.signal?.removeEventListener('abort', onAbort)
      reject(err)
    }

    const onAbort = (): void => {
      const pid = child.pid
      if (typeof pid === 'number' && pid > 0) {
        void killProcessTree(pid)
      }
      finishError(new Error('The operation was cancelled.'))
    }

    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true })
    }

    if (options.timeoutMs && options.timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        const pid = child.pid
        if (typeof pid === 'number' && pid > 0) {
          void killProcessTree(pid)
        }
        finishError(new Error('The media engine timed out while processing this task.'))
      }, options.timeoutMs)
    }

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk
    })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk
    })

    child.once('error', (error) => {
      finishError(new Error(sanitizeEngineMessage(error.message)))
    })

    child.once('close', (code) => {
      if (settled) return
      settled = true
      if (timeoutHandle) clearTimeout(timeoutHandle)
      options.signal?.removeEventListener('abort', onAbort)

      const exitCode = code ?? 1
      if (exitCode !== 0 && !options.allowNonZeroExit) {
        const rawMsg = stderr.trim() || stdout.trim() || `Media task exited with code ${exitCode}.`
        reject(new Error(sanitizeEngineMessage(rawMsg)))
        return
      }

      resolve({ stdout, stderr, exitCode })
    })
  })
}

export async function runHidden(
  command: string,
  args: string[],
  options: RunHiddenOptions = {}
): Promise<RunHiddenResult> {
  return await execHiddenInternal(command, args, options)
}

async function findExecutableInPath(name: string, enginesDir: string): Promise<string | null> {
  const lookupCmd = process.platform === 'win32' ? 'where.exe' : 'which'
  try {
    const result = await execHiddenInternal(lookupCmd, [name], {
      enginesDir,
      timeoutMs: 5_000,
      allowNonZeroExit: true
    })
    if (result.exitCode !== 0) return null
    const lines = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    for (const candidate of lines) {
      if (await fileExists(candidate)) return candidate
    }
  } catch {
    return null
  }
  return null
}

async function verifyVenvHealth(pythonExe: string, enginesDir: string): Promise<boolean> {
  if (!(await fileExists(pythonExe))) return false
  try {
    const res = await execHiddenInternal(
      pythonExe,
      ['-c', 'import gallery_dl, instaloader, requests'],
      {
        enginesDir,
        timeoutMs: 10_000,
        allowNonZeroExit: true
      }
    )
    return res.exitCode === 0
  } catch {
    return false
  }
}

export async function resolveEngineBinary(
  id: EngineId,
  enginesDir?: string
): Promise<string | null> {
  const dir = getEnginesDir(enginesDir)

  const bundledSpec = BUNDLED_EXE_SPEC[id]
  if (bundledSpec) {
    const target = join(dir, bundledSpec.targetName)
    return (await fileExists(target)) ? target : null
  }

  const zipSpec = ZIP_ENGINE_SPEC[id]
  if (zipSpec) {
    const target = join(dir, zipSpec.targetName)
    return (await fileExists(target)) ? target : null
  }

  if (id === 'gallery-dl' || id === 'instaloader') {
    const venv = getVenvPaths(dir)
    const exePath = id === 'gallery-dl' ? venv.galleryDlExe : venv.instaloaderExe
    return (await fileExists(exePath)) ? exePath : null
  }

  if (id === 'ffmpeg') {
    const localName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
    const localFfmpeg = join(dir, localName)
    if (await fileExists(localFfmpeg)) return localFfmpeg
    return await findExecutableInPath('ffmpeg', dir)
  }

  return null
}

export async function resolveEngineInvocation(
  id: EngineId,
  enginesDir?: string
): Promise<EngineInvocation | null> {
  const dir = getEnginesDir(enginesDir)

  if (id === 'gallery-dl' || id === 'instaloader') {
    const venv = getVenvPaths(dir)
    const exePath = id === 'gallery-dl' ? venv.galleryDlExe : venv.instaloaderExe
    if ((await fileExists(venv.pythonExe)) && (await fileExists(exePath))) {
      return {
        command: venv.pythonExe,
        prefixArgs: ['-m', id === 'gallery-dl' ? 'gallery_dl' : 'instaloader']
      }
    }
    return null
  }

  const binary = await resolveEngineBinary(id, dir)
  return binary ? { command: binary, prefixArgs: [] } : null
}

export async function checkEngineHealth(
  enginesDir?: string
): Promise<Record<EngineId, EngineStatus>> {
  const dir = getEnginesDir(enginesDir)
  const venv = getVenvPaths(dir)
  let venvHealthyPromise: Promise<boolean> | null = null
  const isVenvHealthy = (): Promise<boolean> => {
    if (!venvHealthyPromise) {
      venvHealthyPromise = verifyVenvHealth(venv.pythonExe, dir)
    }
    return venvHealthyPromise
  }

  const entries = await Promise.all(
    ALL_ENGINE_IDS.map(async (id): Promise<[EngineId, EngineStatus]> => {
      if (id === 'gallery-dl' || id === 'instaloader') {
        const exePath = id === 'gallery-dl' ? venv.galleryDlExe : venv.instaloaderExe
        if ((await fileExists(exePath)) && (await isVenvHealthy())) {
          return [id, { id, available: true, path: exePath, source: 'venv' }]
        }
        return [id, { id, available: false, path: null, source: 'missing' }]
      }

      if (id === 'ffmpeg') {
        const localName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
        const localFfmpeg = join(dir, localName)
        if (await fileExists(localFfmpeg)) {
          return [id, { id, available: true, path: localFfmpeg, source: 'bundled' }]
        }
        const pathFfmpeg = await findExecutableInPath('ffmpeg', dir)
        if (pathFfmpeg) {
          return [id, { id, available: true, path: pathFfmpeg, source: 'path' }]
        }
        return [id, { id, available: false, path: null, source: 'missing' }]
      }

      const resolved = await resolveEngineBinary(id, dir)
      if (resolved) {
        return [id, { id, available: true, path: resolved, source: 'bundled' }]
      }
      return [id, { id, available: false, path: null, source: 'missing' }]
    })
  )

  return Object.fromEntries(entries) as Record<EngineId, EngineStatus>
}

async function moveFileAtomic(sourcePath: string, targetPath: string): Promise<void> {
  try {
    await rename(sourcePath, targetPath)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EXDEV' || code === 'EEXIST' || code === 'EPERM') {
      await copyFile(sourcePath, targetPath)
      await unlink(sourcePath).catch(() => undefined)
      return
    }
    throw error
  }
}

async function findFilesRecursive(dir: string, targetNames: Set<string>): Promise<Map<string, string>> {
  const found = new Map<string, string>()
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      const nested = await findFilesRecursive(fullPath, targetNames)
      for (const [k, v] of nested) {
        if (!found.has(k)) found.set(k, v)
      }
    } else if (entry.isFile()) {
      const lower = entry.name.toLowerCase()
      if (targetNames.has(lower) && !found.has(lower)) {
        found.set(lower, fullPath)
      }
    }
  }
  return found
}

async function extractZipFile(
  zipPath: string,
  destDir: string,
  enginesDir: string,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) throw new Error('The operation was cancelled.')
  await mkdir(destDir, { recursive: true })
  try {
    await execHiddenInternal('tar.exe', ['-xf', zipPath, '-C', destDir], {
      enginesDir,
      timeoutMs: 120_000,
      signal
    })
  } catch (err) {
    if (signal?.aborted) throw err
    if (process.platform !== 'win32') throw new Error('Unable to extract media engine archive.')
    const escapedZip = zipPath.replace(/'/g, "''")
    const escapedDest = destDir.replace(/'/g, "''")
    await execHiddenInternal(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Expand-Archive -LiteralPath '${escapedZip}' -DestinationPath '${escapedDest}' -Force`
      ],
      {
        enginesDir,
        timeoutMs: 120_000,
        signal
      }
    )
  }
}

async function extractBinaryFromZip(
  zipPath: string,
  enginesDir: string,
  targetNames: string[],
  primaryName: string,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) throw new Error('The operation was cancelled.')
  if (!(await fileExists(zipPath))) {
    throw new Error('VeloxGet could not locate the media engine package.')
  }
  await mkdir(enginesDir, { recursive: true })
  const tempExtractDir = join(
    enginesDir,
    `_tmp_extract_${basename(primaryName, '.exe')}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
  )
  try {
    await extractZipFile(zipPath, tempExtractDir, enginesDir, signal)
    if (signal?.aborted) throw new Error('The operation was cancelled.')
    const wanted = new Set(targetNames.map((n) => n.toLowerCase()))
    const located = await findFilesRecursive(tempExtractDir, wanted)
    const primarySource = located.get(primaryName.toLowerCase())
    if (!primarySource) {
      throw new Error('VeloxGet could not find the required media binary inside the package.')
    }

    for (const [lowerName, srcPath] of located) {
      const canonicalName = targetNames.find((n) => n.toLowerCase() === lowerName) ?? lowerName
      const finalTarget = join(enginesDir, canonicalName)
      const stagedTarget = `${finalTarget}.tmp.${Date.now()}`
      await copyFile(srcPath, stagedTarget)
      await moveFileAtomic(stagedTarget, finalTarget)
    }

    return join(enginesDir, primaryName)
  } finally {
    await rm(tempExtractDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function findSystemPython(
  enginesDir: string,
  signal?: AbortSignal
): Promise<{ command: string; prefixArgs: string[] }> {
  const candidates: Array<{ command: string; prefixArgs: string[] }> =
    process.platform === 'win32'
      ? [
          { command: 'python', prefixArgs: [] },
          { command: 'py', prefixArgs: ['-3'] },
          { command: 'python3', prefixArgs: [] }
        ]
      : [
          { command: 'python3', prefixArgs: [] },
          { command: 'python', prefixArgs: [] }
        ]

  for (const candidate of candidates) {
    if (signal?.aborted) throw new Error('The operation was cancelled.')
    try {
      const res = await execHiddenInternal(candidate.command, [...candidate.prefixArgs, '--version'], {
        enginesDir,
        timeoutMs: 10_000,
        allowNonZeroExit: true,
        signal
      })
      if (res.exitCode === 0) return candidate
    } catch (err) {
      if (signal?.aborted) throw err
      // Try next Python candidate.
    }
  }

  throw new Error('Python 3 runtime was not found on this system.')
}

async function ensurePythonVenv(
  enginesDir: string,
  sourceDir: string,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) throw new Error('The operation was cancelled.')
  const venv = getVenvPaths(enginesDir)
  const galleryReady = (await fileExists(venv.galleryDlExe)) && (await verifyVenvHealth(venv.pythonExe, enginesDir))
  const instaloaderReady = await fileExists(venv.instaloaderExe)
  if (galleryReady && instaloaderReady) return

  const galleryWhl = join(sourceDir, WHEEL_REL_PATHS.galleryDl)
  const instaloaderWhl = join(sourceDir, WHEEL_REL_PATHS.instaloader)
  if (!(await fileExists(galleryWhl)) || !(await fileExists(instaloaderWhl))) {
    throw new Error('VeloxGet could not locate the media gallery packages.')
  }

  await mkdir(enginesDir, { recursive: true })

  // Recreate cleanly if an existing .venv is corrupted/incomplete.
  if (await fileExists(venv.pythonExe)) {
    const healthy = await verifyVenvHealth(venv.pythonExe, enginesDir)
    if (!healthy) {
      await rm(venv.venvDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  try {
    if (!(await fileExists(venv.pythonExe))) {
      await rm(venv.venvDir, { recursive: true, force: true }).catch(() => undefined)
      const sysPython = await findSystemPython(enginesDir, signal)
      await execHiddenInternal(
        sysPython.command,
        [...sysPython.prefixArgs, '-m', 'venv', venv.venvDir],
        {
          enginesDir,
          timeoutMs: 120_000,
          signal
        }
      )
    }

    await execHiddenInternal(
      venv.pythonExe,
      ['-m', 'pip', 'install', '--disable-pip-version-check', galleryWhl, instaloaderWhl],
      {
        enginesDir,
        timeoutMs: 180_000,
        signal
      }
    )

    const verified = await verifyVenvHealth(venv.pythonExe, enginesDir)
    if (
      !verified ||
      !(await fileExists(venv.galleryDlExe)) ||
      !(await fileExists(venv.instaloaderExe))
    ) {
      await rm(venv.venvDir, { recursive: true, force: true }).catch(() => undefined)
      throw new Error('VeloxGet could not verify the gallery media environment.')
    }
  } catch (err) {
    await rm(venv.venvDir, { recursive: true, force: true }).catch(() => undefined)
    if (signal?.aborted) {
      throw new Error('The operation was cancelled.')
    }
    const raw = err instanceof Error ? err.message : String(err)
    throw new Error(sanitizeEngineMessage(raw))
  }
}

async function downloadAndInstallFfmpeg(
  enginesDir: string,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) throw new Error('The operation was cancelled.')
  const ffmpegUrl = process.env.VELOXGET_FFMPEG_URL ?? DEFAULT_FFMPEG_URL
  await mkdir(enginesDir, { recursive: true })
  const tempZip = join(enginesDir, `_tmp_ffmpeg_${Date.now()}.zip`)

  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 180_000)
    const onAbort = (): void => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    let buffer: Buffer
    try {
      const response = await fetch(ffmpegUrl, { redirect: 'follow', signal: controller.signal })
      if (!response.ok) {
        throw new Error(`Unable to download media processor components (HTTP ${response.status}).`)
      }
      buffer = Buffer.from(await response.arrayBuffer())
    } catch (err) {
      if (signal?.aborted) {
        throw new Error('The operation was cancelled.')
      }
      if (controller.signal.aborted) {
        throw new Error('Timed out while downloading media processor components.')
      }
      throw err
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    await writeFile(tempZip, buffer)

    const primaryName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
    const secondaryName = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'
    return await extractBinaryFromZip(
      tempZip,
      enginesDir,
      [primaryName, secondaryName],
      primaryName,
      signal
    )
  } finally {
    await rm(tempZip, { force: true }).catch(() => undefined)
  }
}

async function performEnsureEngine(
  id: EngineId,
  enginesDir: string,
  sourceDir: string,
  allowDownloadFfmpeg: boolean,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) {
    throw new Error('The operation was cancelled.')
  }

  if (id === 'gallery-dl' || id === 'instaloader') {
    await ensurePythonVenv(enginesDir, sourceDir, signal)
    const venv = getVenvPaths(enginesDir)
    return id === 'gallery-dl' ? venv.galleryDlExe : venv.instaloaderExe
  }

  if (id === 'ffmpeg') {
    const existing = await resolveEngineBinary('ffmpeg', enginesDir)
    if (existing) return existing
    if (!allowDownloadFfmpeg) {
      throw new Error('VeloxGet media processor component is not available.')
    }
    return await downloadAndInstallFfmpeg(enginesDir, signal)
  }

  const existing = await resolveEngineBinary(id, enginesDir)
  if (existing) return existing

  await mkdir(enginesDir, { recursive: true })

  const bundledSpec = BUNDLED_EXE_SPEC[id]
  if (bundledSpec) {
    const srcPath = join(sourceDir, bundledSpec.sourceRelPath)
    if (!(await fileExists(srcPath))) {
      throw new Error('VeloxGet could not locate the required media engine.')
    }
    const finalPath = join(enginesDir, bundledSpec.targetName)
    const tempPath = `${finalPath}.tmp.${Date.now()}`
    await copyFile(srcPath, tempPath)
    await moveFileAtomic(tempPath, finalPath)
    return finalPath
  }

  const zipSpec = ZIP_ENGINE_SPEC[id]
  if (zipSpec) {
    const srcZip = join(sourceDir, zipSpec.sourceRelPath)
    return await extractBinaryFromZip(
      srcZip,
      enginesDir,
      [zipSpec.targetName],
      zipSpec.targetName,
      signal
    )
  }

  throw new Error('Unsupported VeloxGet media engine requested.')
}

async function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) {
    throw new Error('The operation was cancelled.')
  }
  if (!signal) return await promise
  return await new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new Error('The operation was cancelled.'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort)
        resolve(val)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      }
    )
  })
}

async function waitForEnsureEntry(
  entry: EnsureLockEntry,
  id: EngineId,
  enginesDir: string,
  signal?: AbortSignal
): Promise<string> {
  entry.activeWaiters += 1
  let released = false
  const release = (): void => {
    if (released) return
    released = true
    entry.releaseWaiter()
  }
  if (signal) {
    signal.addEventListener('abort', release, { once: true })
  }
  try {
    const resolvedFromLock = await raceWithAbort(entry.promise, signal)
    if (id === 'gallery-dl' || id === 'instaloader') {
      const resolved = await resolveEngineBinary(id, enginesDir)
      if (resolved) return resolved
    }
    return resolvedFromLock
  } finally {
    signal?.removeEventListener('abort', release)
    release()
  }
}

export async function ensureEngine(
  id: EngineId,
  options?: EnsureEngineOptions
): Promise<string> {
  const signal = options?.signal
  if (signal?.aborted) {
    throw new Error('The operation was cancelled.')
  }

  const enginesDir = getEnginesDir(options?.enginesDir)
  const sourceDir = getSourceEnginesDir(options?.sourceDir)
  const allowDownloadFfmpeg = options?.allowDownloadFfmpeg ?? true

  // Share a single lock key for the Python venv engines so concurrent gallery-dl/instaloader calls
  // don't race pip/venv creation on the same directory.
  const lockId = id === 'gallery-dl' || id === 'instaloader' ? 'python-venv' : id
  const lockKey = `${enginesDir}::${lockId}`

  while (true) {
    if (signal?.aborted) {
      throw new Error('The operation was cancelled.')
    }
    const existingLock = ensureLocks.get(lockKey)
    if (!existingLock) break
    if (!existingLock.controller.signal.aborted) {
      return await waitForEnsureEntry(existingLock, id, enginesDir, signal)
    }
    await raceWithAbort(
      existingLock.promise.catch(() => undefined),
      signal
    )
  }

  const controller = new AbortController()
  const entry: EnsureLockEntry = {
    promise: Promise.resolve(''),
    controller,
    activeWaiters: 0,
    settled: false,
    releaseWaiter: () => {
      entry.activeWaiters = Math.max(0, entry.activeWaiters - 1)
      if (entry.activeWaiters === 0 && !entry.settled) {
        entry.controller.abort()
      }
    }
  }

  entry.promise = performEnsureEngine(
    id,
    enginesDir,
    sourceDir,
    allowDownloadFfmpeg,
    controller.signal
  ).finally(() => {
    entry.settled = true
    if (ensureLocks.get(lockKey) === entry) {
      ensureLocks.delete(lockKey)
    }
  })

  ensureLocks.set(lockKey, entry)
  return await waitForEnsureEntry(entry, id, enginesDir, signal)
}

export async function ensureEngineInvocation(
  id: EngineId,
  options?: EnsureEngineOptions
): Promise<EngineInvocation> {
  const resolvedPath = await ensureEngine(id, options)
  if (id === 'gallery-dl' || id === 'instaloader') {
    const dir = getEnginesDir(options?.enginesDir)
    const venv = getVenvPaths(dir)
    return {
      command: venv.pythonExe,
      prefixArgs: ['-m', id === 'gallery-dl' ? 'gallery_dl' : 'instaloader']
    }
  }
  return { command: resolvedPath, prefixArgs: [] }
}

export async function setupAllEnginesFromSource(
  options?: EnsureEngineOptions
): Promise<Record<EngineId, EngineStatus>> {
  const signal = options?.signal
  if (signal?.aborted) {
    throw new Error('The operation was cancelled.')
  }
  const enginesDir = getEnginesDir(options?.enginesDir)
  const sourceDir = getSourceEnginesDir(options?.sourceDir)

  const coreIds: readonly EngineId[] = [
    'yt-dlp',
    'lux',
    'n_m3u8dl',
    'spotdl',
    'gallery-dl',
    'instaloader',
    'aria2c',
    'rclone'
  ]

  for (const id of coreIds) {
    await ensureEngine(id, { enginesDir, sourceDir, signal })
  }

  if (options?.allowDownloadFfmpeg) {
    await ensureEngine('ffmpeg', { enginesDir, sourceDir, allowDownloadFfmpeg: true, signal })
  }

  return await checkEngineHealth(enginesDir)
}
