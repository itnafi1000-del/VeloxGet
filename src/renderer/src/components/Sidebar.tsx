import type { DownloadFilter } from '../store/useAppStore'
import { useAppStore } from '../store/useAppStore'
import { cn } from 'cn'
import {
  AlertTriangle,
  ArrowDownToLine,
  CheckCircle2,
  Info,
  Layers,
  Plus,
  Send,
  Settings,
  ShieldCheck,
  Wifi
} from 'lucide-react'
import veloxMark from '../assets/veloxget-mark.png'
import { Switch } from './ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip'

interface NavItem {
  id: DownloadFilter
  label: string
  icon: React.ComponentType<{ className?: string }>
}

const NAV_ITEMS: NavItem[] = [
  { id: 'all', label: 'All Downloads', icon: Layers },
  { id: 'progress', label: 'Active & Queued', icon: ArrowDownToLine },
  { id: 'finished', label: 'Completed', icon: CheckCircle2 },
  { id: 'failed', label: 'Needs Attention', icon: AlertTriangle }
]

/** Left glassmorphism navigation sidebar for VeloxGet: branding, quick actions, filters,
 * live network summary, and the PC Shutdown Guard toggle. */
export function Sidebar(): React.JSX.Element {
  const downloads = useAppStore((store) => store.downloads)
  const history = useAppStore((store) => store.history)
  const interfaces = useAppStore((store) => store.interfaces)
  const downloadFilter = useAppStore((store) => store.downloadFilter)
  const setDownloadFilter = useAppStore((store) => store.setDownloadFilter)
  const setView = useAppStore((store) => store.setView)
  const view = useAppStore((store) => store.view)
  const openNewDownload = useAppStore((store) => store.openNewDownload)
  const openTelegram = useAppStore((store) => store.openTelegram)
  const openSettings = useAppStore((store) => store.openSettings)
  const preventShutdown = useAppStore((store) => store.preventShutdownWhileDownloading)
  const setPreventShutdown = useAppStore((store) => store.setPreventShutdownWhileDownloading)

  const activeDownloads = Object.values(downloads).filter((d) => d.status !== 'cancelled')
  const runningCount = activeDownloads.filter((d) => d.status === 'downloading').length
  const progressCount = activeDownloads.filter(
    (d) => d.status === 'downloading' || d.status === 'queued' || d.status === 'paused'
  ).length
  const finishedCount =
    activeDownloads.filter((d) => d.status === 'completed').length + history.length
  const failedCount = activeDownloads.filter((d) => d.status === 'error').length

  const counts: Record<DownloadFilter, number> = {
    all: activeDownloads.length + history.length,
    progress: progressCount,
    finished: finishedCount,
    failed: failedCount
  }

  const networkCount = interfaces.length
  const shutdownGuardArmed = preventShutdown && runningCount > 0

  return (
    <aside
      aria-label="Sidebar"
      className="velox-glass flex w-[238px] shrink-0 flex-col justify-between border-r border-border px-3.5 py-4"
    >
      <div className="flex flex-col gap-5">
        {/* Brand Header */}
        <div className="flex items-center gap-3 rounded-xl border border-border-subtle bg-secondary/40 px-3 py-2.5">
          <img
            src={veloxMark}
            alt="VeloxGet"
            className="size-10 shrink-0 rounded-lg object-cover shadow-[0_0_16px_rgba(6,214,242,0.28)]"
          />
          <div className="min-w-0">
            <div className="flex items-baseline text-[16px] leading-tight font-bold tracking-tight">
              <span className="text-foreground">Velox</span>
              <span className="text-[var(--color-accent)]">Get</span>
            </div>
            <div className="mt-0.5 truncate font-mono text-[8.5px] font-medium tracking-[0.14em] text-muted-foreground uppercase">
              FAST. SMART. EFFORTLESS.
            </div>
          </div>
        </div>

        {/* Primary Actions */}
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => openNewDownload()}
            className="flex min-h-9 w-full items-center justify-center gap-2 rounded-lg bg-[var(--color-accent)] px-3 text-[13px] font-semibold text-[var(--color-accent-onsolid)] shadow-[0_0_20px_rgba(6,214,242,0.25)] transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
          >
            <Plus aria-hidden="true" className="size-4 stroke-[2.5]" />
            New Download
          </button>
          <button
            type="button"
            onClick={() => openTelegram()}
            className="flex min-h-9 w-full items-center justify-center gap-2 rounded-lg border border-border bg-secondary/50 px-3 text-[12.5px] font-medium text-foreground transition hover:border-border-strong hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
          >
            <Send aria-hidden="true" className="size-3.5 text-[var(--color-accent)]" />
            Telegram Saved
          </button>
        </div>

        {/* Navigation Filters */}
        <nav aria-label="Download categories" className="flex flex-col gap-1">
          <div className="px-2 pb-1 font-mono text-[10px] font-medium tracking-[0.16em] text-muted-foreground uppercase">
            Library
          </div>
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const isSelected = view.name === 'list' && downloadFilter === id
            return (
              <button
                key={id}
                type="button"
                aria-current={isSelected ? 'page' : undefined}
                onClick={() => {
                  setDownloadFilter(id)
                  setView({ name: 'list' })
                }}
                className={cn(
                  'flex min-h-9 w-full items-center justify-between rounded-lg px-2.5 text-[12.5px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background',
                  isSelected
                    ? 'border border-border-strong bg-[var(--color-accent)]/12 text-foreground shadow-[inset_0_0_12px_rgba(6,214,242,0.08)]'
                    : 'border border-transparent text-[var(--text-secondary)] hover:bg-secondary/50 hover:text-foreground'
                )}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon
                    aria-hidden="true"
                    className={cn(
                      'size-3.5 shrink-0',
                      isSelected ? 'text-[var(--color-accent)]' : 'text-muted-foreground'
                    )}
                  />
                  <span className="truncate">{label}</span>
                </span>
                <span
                  className={cn(
                    'rounded-full px-1.5 py-0.5 font-mono text-[10.5px] leading-none tabular-nums',
                    isSelected
                      ? 'bg-[var(--color-accent)]/15 text-foreground'
                      : 'bg-secondary text-muted-foreground'
                  )}
                >
                  {counts[id]}
                </span>
              </button>
            )
          })}
        </nav>
      </div>

      {/* Bottom Status & Shutdown Guard */}
      <div className="flex flex-col gap-2.5">
        {/* PC Shutdown Guard */}
        <div
          className={cn(
            'rounded-xl border px-3 py-2.5 transition',
            shutdownGuardArmed
              ? 'border-[var(--color-accent)]/45 bg-[var(--color-accent)]/10 shadow-[0_0_18px_rgba(6,214,242,0.12)]'
              : 'border-border bg-secondary/40'
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <label
                htmlFor="shutdown-guard-switch"
                className="flex items-center gap-2 text-[12px] font-semibold text-foreground"
              >
                <ShieldCheck
                  aria-hidden="true"
                  className={cn(
                    'size-4 shrink-0',
                    shutdownGuardArmed ? 'text-[var(--color-accent)]' : 'text-muted-foreground'
                  )}
                />
                Shutdown Guard
              </label>
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label="About Shutdown Guard"
                      className="relative flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground after:absolute after:-inset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Info aria-hidden="true" className="size-3" />
                    </button>
                  }
                />
                <TooltipContent>
                  Prevents Windows shutdown and system sleep while downloads are running
                </TooltipContent>
              </Tooltip>
            </div>
            <Switch
              id="shutdown-guard-switch"
              aria-label="Prevent PC shutdown while downloading"
              checked={preventShutdown}
              onCheckedChange={setPreventShutdown}
            />
          </div>
          <p className="mt-1.5 font-mono text-[10px] leading-snug text-muted-foreground">
            {shutdownGuardArmed
              ? 'Active: PC shutdown & sleep blocked while downloading'
              : preventShutdown
                ? 'Armed: blocks PC shutdown during downloads'
                : 'Off: PC can sleep or shut down anytime'}
          </p>
        </div>

        {/* Active Networks Pill + Settings */}
        <div className="flex items-center justify-between gap-2 rounded-xl border border-border-subtle bg-secondary/35 px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <Wifi aria-hidden="true" className="size-3.5 shrink-0 text-[var(--color-accent)]" />
            <span className="truncate font-mono text-[11px] text-[var(--text-secondary)]">
              {networkCount} {networkCount === 1 ? 'network' : 'networks'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => openSettings()}
            className="flex min-h-9 items-center gap-1.5 rounded-md border border-border bg-secondary px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition hover:border-border-strong hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
          >
            <Settings aria-hidden="true" className="size-3" />
            Settings
          </button>
        </div>
      </div>
    </aside>
  )
}
