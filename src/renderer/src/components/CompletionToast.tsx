import { CheckCircle2, FolderOpen, X } from 'lucide-react'
import { useEffect } from 'react'
import { useAppStore } from '../store/useAppStore'
import { formatBytes } from '../utils/format'
import { Button } from './ui/button'

function playCompletionChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const now = ctx.currentTime
    const notes = [587.33, 880] // D5 -> A5
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, now + i * 0.11)
      gain.gain.setValueAtTime(0.0001, now + i * 0.11)
      gain.gain.exponentialRampToValueAtTime(0.08, now + i * 0.11 + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.11 + 0.28)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + i * 0.11)
      osc.stop(now + i * 0.11 + 0.3)
    })
    setTimeout(() => void ctx.close().catch(() => {}), 800)
  } catch {
    // Ignore audio context restrictions
  }
}

/** In-app Glassmorphism completion toast when a download finishes. */
export function CompletionToast(): React.JSX.Element | null {
  const toast = useAppStore((store) => store.completedToast)
  const dismiss = useAppStore((store) => store.dismissCompletedToast)

  useEffect(() => {
    if (!toast) return
    playCompletionChime()
    const timer = setTimeout(() => dismiss(), 8000)
    return () => clearTimeout(timer)
  }, [toast, dismiss])

  if (!toast) return null

  return (
    <div
      role="status"
      aria-live="polite"
      className="velox-glass fixed right-4 bottom-12 z-50 flex w-[340px] max-w-[calc(100vw-2rem)] flex-col gap-2.5 rounded-xl border border-[var(--color-accent)]/45 p-3.5 shadow-[0_12px_36px_rgba(0,0,0,0.45),0_0_20px_rgba(6,214,242,0.16)]"
    >
      <div className="flex items-start gap-2.5">
        <CheckCircle2
          aria-hidden="true"
          className="mt-0.5 size-5 shrink-0 text-[var(--color-success)]"
        />
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-semibold text-foreground">Download complete</div>
          <div className="mt-0.5 truncate text-[12px] text-[var(--text-secondary)]" title={toast.fileName}>
            {toast.fileName}
          </div>
          {toast.totalBytes > 0 && (
            <div className="mt-0.5 font-mono text-[10.5px] text-muted-foreground">
              {formatBytes(toast.totalBytes)}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss notification"
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      </div>
      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          size="xs"
          variant="secondary"
          onClick={() => {
            void window.plexo.revealDownload(toast.id).catch(() => {})
            dismiss()
          }}
        >
          <FolderOpen aria-hidden="true" data-icon="inline-start" />
          Show in folder
        </Button>
        {!toast.isFolder && (
          <Button
            type="button"
            size="xs"
            onClick={() => {
              void window.plexo.openDownload(toast.id).catch(() => {})
              dismiss()
            }}
          >
            Open file
          </Button>
        )}
      </div>
    </div>
  )
}
