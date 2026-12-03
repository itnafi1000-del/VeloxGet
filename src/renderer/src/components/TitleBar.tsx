import { TITLE_BAR_HEIGHT } from '../theme'
import veloxMark from '../assets/veloxget-mark.png'

const isMac = window.plexo.platform === 'darwin'

/** The window's title bar, the same on every OS: VeloxGet branding centered on a frosted glass
 * strip the window is dragged by. */
export function TitleBar(): React.JSX.Element {
  return (
    <div
      style={{ height: TITLE_BAR_HEIGHT }}
      className={`velox-glass flex shrink-0 items-center justify-center border-b border-border [-webkit-app-region:drag] ${
        isMac ? 'px-[94px]' : 'px-[140px]'
      }`}
    >
      <div className="flex items-center gap-2 truncate">
        <img src={veloxMark} alt="" className="size-4 rounded-[4px] object-cover" />
        <span className="font-sans text-[13px] leading-none font-bold tracking-tight text-foreground">
          Velox<span className="text-[var(--color-accent)]">Get</span>
        </span>
        <span className="hidden font-mono text-[10px] tracking-[0.14em] text-muted-foreground uppercase sm:inline">
          · FAST. SMART. EFFORTLESS. DOWNLOADS.
        </span>
      </div>
    </div>
  )
}
