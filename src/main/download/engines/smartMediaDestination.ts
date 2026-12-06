import { lstat, readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, join, relative } from 'node:path'
import { DownloadFile } from '../downloadFile'
import { pathExists, reserveSmartMediaStagingDir } from '../paths'

interface StagedFile {
  fullPath: string
  relPath: string
  size: number
}

const TEMP_SUFFIX_RE = /\.(?:part|ytdl|aria2|tmp)$/i
const MAX_EXTENSION_BYTES = 32
const PLAYLIST_PLACEHOLDER_EXTS = new Set(['.mp4', '.mkv', '.webm', '.mp3', '.m4a', '.bin', '.zip'])

async function collectFilesRecursive(
  rootDir: string,
  currentDir: string,
  out: StagedFile[]
): Promise<void> {
  const entries = await readdir(currentDir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = join(currentDir, entry.name)
    if (entry.isDirectory()) {
      await collectFilesRecursive(rootDir, fullPath, out)
    } else if (entry.isFile()) {
      const info = await stat(fullPath).catch(() => null)
      if (!info) continue
      out.push({
        fullPath,
        relPath: relative(rootDir, fullPath),
        size: info.size
      })
    }
  }
}

export class SmartMediaDestination extends DownloadFile {
  publishedPath?: string
  publishedFolder = false
  publishedFiles?: string[]
  publishedBytes = 0
  private pendingIdentity?: { dev: number; ino: number }

  static async create(
    directory: string,
    fileName: string
  ): Promise<{ destinationPath: string; file: SmartMediaDestination }> {
    const destinationPath = await reserveSmartMediaStagingDir(directory, fileName)
    return {
      destinationPath,
      file: new SmartMediaDestination(`${destinationPath}.plexo`)
    }
  }

  /** Returns the filesystem identity recorded during the most recent `publish()` attempt
   * (for single-file output, the staged file's dev/ino rather than the staging directory's). */
  async publicationIdentityFor(): Promise<{ dev: number; ino: number }> {
    if (this.pendingIdentity) return this.pendingIdentity
    const info = await stat(this.path)
    return { dev: info.dev, ino: info.ino }
  }

  override sync(): Promise<void> {
    return Promise.resolve()
  }

  override async size(): Promise<number> {
    const rootInfo = await lstat(this.path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!rootInfo) return -1
    if (!rootInfo.isDirectory()) return rootInfo.size

    const files: StagedFile[] = []
    await collectFilesRecursive(this.path, this.path, files).catch(() => undefined)
    return files.reduce((sum, file) => sum + file.size, 0)
  }

  override async publish(
    destinationPath: string,
    _expectedBytes: number,
    beforeAttempt: (candidate: string) => Promise<void>
  ): Promise<string> {
    const allFiles: StagedFile[] = []
    await collectFilesRecursive(this.path, this.path, allFiles)

    // Remove transient engine control files left behind after completion.
    const tempFiles = allFiles.filter((file) => TEMP_SUFFIX_RE.test(file.fullPath))
    for (const temp of tempFiles) {
      await rm(temp.fullPath, { force: true }).catch(() => undefined)
    }

    const mediaFiles = allFiles.filter((file) => !TEMP_SUFFIX_RE.test(file.fullPath))
    if (mediaFiles.length === 0) {
      throw new Error('VeloxGet could not find any completed media files to save.')
    }

    const directory = dirname(destinationPath)

    if (mediaFiles.length === 1) {
      const staged = mediaFiles[0]
      const actualExt = extname(staged.fullPath)
      const destExt = extname(destinationPath)
      const usableDestExt = Buffer.byteLength(destExt) <= MAX_EXTENSION_BYTES ? destExt : ''
      const stem = usableDestExt ? basename(destinationPath, usableDestExt) : basename(destinationPath)
      const targetExt =
        actualExt && Buffer.byteLength(actualExt) <= MAX_EXTENSION_BYTES ? actualExt : usableDestExt

      const stagedStat = await stat(staged.fullPath)
      this.pendingIdentity = { dev: stagedStat.dev, ino: stagedStat.ino }

      for (let index = 0; index < 10_000; index += 1) {
        const suffix = index === 0 ? '' : ` (${index})`
        if (Buffer.byteLength(`${suffix}${targetExt}`) >= 255) {
          throw new Error('The file extension is too long')
        }
        const chars = Array.from(stem)
        while (Buffer.byteLength(`${chars.join('')}${suffix}${targetExt}`) > 255) {
          chars.pop()
        }
        const candidate = join(directory, `${chars.join('')}${suffix}${targetExt}`)
        if (candidate !== destinationPath && (await pathExists(`${candidate}.plexo`))) continue
        if (await pathExists(candidate)) continue

        await beforeAttempt(candidate)
        if (await pathExists(candidate)) continue

        try {
          await rename(staged.fullPath, candidate)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
          throw error
        }

        await rm(this.path, { recursive: true, force: true }).catch(() => undefined)
        this.publishedPath = candidate
        this.publishedFolder = false
        this.publishedFiles = undefined
        this.publishedBytes = staged.size
        return candidate
      }

      throw new Error('Could not find an unused file name for this download')
    }

    // Multi-file output (gallery, playlist, multi-file cloud/metalink transfer): publish folder.
    const rawName = basename(destinationPath)
    const rawExt = extname(rawName)
    const folderBase = PLAYLIST_PLACEHOLDER_EXTS.has(rawExt.toLowerCase())
      ? basename(rawName, rawExt)
      : rawName

    const dirStat = await stat(this.path)
    this.pendingIdentity = { dev: dirStat.dev, ino: dirStat.ino }

    for (let index = 0; index < 10_000; index += 1) {
      const suffix = index === 0 ? '' : ` (${index})`
      const chars = Array.from(folderBase)
      while (Buffer.byteLength(`${chars.join('')}${suffix}`) > 255) {
        chars.pop()
      }
      const candidate = join(directory, `${chars.join('')}${suffix}`)
      if (candidate !== destinationPath && (await pathExists(`${candidate}.plexo`))) continue
      if (await pathExists(candidate)) continue

      await beforeAttempt(candidate)
      if (await pathExists(candidate)) continue

      try {
        await rename(this.path, candidate)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
        throw error
      }

      this.publishedPath = candidate
      this.publishedFolder = true
      this.publishedFiles = mediaFiles.map((file) => file.relPath)
      this.publishedBytes = mediaFiles.reduce((sum, file) => sum + file.size, 0)
      return candidate
    }

    throw new Error('Could not find an unused folder name for this download')
  }

  override async discard(): Promise<void> {
    await rm(this.path, { recursive: true, force: true })
  }

  override async discardLeftover(): Promise<void> {
    await rm(this.path, { recursive: true, force: true }).catch(() => undefined)
  }
}
