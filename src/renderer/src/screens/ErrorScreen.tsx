import type { DownloadState } from '@shared/types'
import { Folder } from 'lucide-react'
import { useState } from 'react'
import { ColorBadge } from '../components/ColorBadge'
import { DetailHeader } from '../components/DetailHeader'
import { TruncatedText } from '../components/TruncatedText'
import { UsenetServerButton } from '../components/UsenetServerDialog'
import { KIND_PALETTE } from '../theme'
import {
  describeError,
  fileExtensionBadge,
  formatBytes,
  formatPercent,
  isFolder,
  smartMediaCategoryLabel,
  wantedBytes
} from '../utils/format'

export function ErrorScreen({ download }: { download: DownloadState }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const cancelled = download.status === 'cancelled'
  const knownSize = download.totalBytes > 0
  const percent = knownSize ? formatPercent(download.bytesDownloaded, wantedBytes(download)) : 0
  const heading = cancelled ? 'Download cancelled' : 'Download failed'
  const description = cancelled
    ? 'The download was stopped before finishing.'
    : download.error
      ? describeError(download.error)
      : 'The download stopped unexpectedly. Try again.'

  const handleCopyUrl = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(download.url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Ignore clipboard write failures
    }
  }

  return (
    <div className="flex h-full flex-col bg-background">
      <DetailHeader download={download} />
      <div className="flex flex-1 flex-col items-center justify-center px-5 py-6">
        <div className="flex w-full max-w-[440px] flex-col items-center gap-[18px] rounded-xl border-[0.5px] border-border bg-card p-6 text-center">
          {/* Status Icon */}
          <div
            className={`flex size-12 shrink-0 items-center justify-center rounded-full border ${
              cancelled
                ? 'border-[var(--color-usb-border)] bg-[var(--color-usb-bg)]'
                : 'border-[var(--color-danger-border)] bg-[var(--color-danger-bg)]'
            }`}
          >
            {cancelled ? (
              <svg viewBox="0 0 24 24" className="size-[22px]" aria-hidden="true">
                <circle
                  cx="12"
                  cy="12"
                  r="9"
                  fill="none"
                  stroke="var(--color-usb-text)"
                  strokeWidth="2"
                />
                <line
                  x1="8"
                  y1="12"
                  x2="16"
                  y2="12"
                  stroke="var(--color-usb-text)"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" className="size-[22px]" aria-hidden="true">
                <circle
                  cx="12"
                  cy="12"
                  r="9"
                  fill="none"
                  className="stroke-destructive"
                  strokeWidth="2"
                />
                <line
                  x1="12"
                  y1="8"
                  x2="12"
                  y2="12.5"
                  className="stroke-destructive"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                />
                <circle cx="12" cy="15.5" r="1.2" className="fill-destructive" />
              </svg>
            )}
          </div>

          {/* Heading */}
          <div role="alert" className="flex flex-col gap-[5px]">
            <h1 className="font-sans text-[17px] leading-[1.2] font-bold text-foreground">
              {heading}
            </h1>
            <div className="font-sans text-[12px] leading-[1.4] text-[var(--text-secondary)]">
              {description}
            </div>
          </div>

          {/* What an NZB download most often fails on is the server's settings: they open here. */}
          {download.kind === 'nzb' && !cancelled && (
            <div className="flex items-center gap-2 font-sans text-[12px] text-[var(--text-secondary)]">
              Usenet server
              <UsenetServerButton host={download.server} />
            </div>
          )}

          {/* File capsule */}
          <div className="flex w-full items-center gap-[11px] rounded-[9px] border-[0.5px] border-border bg-background p-[10px_12px] text-left">
            <div
              aria-hidden="true"
              className="flex size-[34px] shrink-0 items-center justify-center rounded-[7px] border-[0.5px] border-[var(--border-strong)] bg-card font-mono text-[8.5px] leading-none font-semibold text-[var(--text-secondary)]"
            >
              {isFolder(download) ? (
                <Folder aria-hidden="true" className="size-[15px]" />
              ) : (
                fileExtensionBadge(download.fileName)
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <TruncatedText
                  text={download.fileName}
                  className="font-sans text-[12.5px] leading-[1.3] font-semibold text-foreground"
                />
                {download.kind === 'smart-media' && (
                  <ColorBadge
                    bg={KIND_PALETTE.wifi.bg}
                    border={KIND_PALETTE.wifi.border}
                    text={KIND_PALETTE.wifi.text}
                    className="h-4 shrink-0 rounded-[3.5px] px-[6px] font-mono text-[9.5px] font-semibold tracking-[0.08em] uppercase"
                  >
                    {smartMediaCategoryLabel(download.category)}
                  </ColorBadge>
                )}
              </div>
              <div className="mt-0.5 font-mono text-[11px] leading-none tabular-nums text-muted-foreground">
                {download.bytesDownloaded > 0 ? (
                  <>
                    {formatBytes(download.bytesDownloaded)}
                    {knownSize
                      ? ` of ${formatBytes(wantedBytes(download))} (${percent}%)`
                      : ' downloaded'}
                  </>
                ) : (
                  'No data downloaded'
                )}
              </div>
            </div>
          </div>

          <div className="flex w-full min-w-0 items-center gap-2 border-t-[0.5px] border-border pt-3">
            <div className="min-w-0 flex-1 text-left font-mono text-[11px] leading-none text-muted-foreground">
              <TruncatedText text={download.url} />
            </div>
            <button
              type="button"
              onClick={handleCopyUrl}
              className={`min-h-9 shrink-0 rounded-md border-none bg-transparent px-2.5 py-1 font-mono text-[11px] leading-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                copied ? 'text-[var(--color-success)]' : 'text-primary'
              }`}
            >
              {copied ? 'Copied' : 'Copy link'}
            </button>
            <span role="status" aria-live="polite" className="sr-only">
              {copied ? 'Link copied to clipboard' : ''}
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
