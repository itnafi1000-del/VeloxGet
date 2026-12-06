import { cn } from 'cn'

/** The bottom bar every screen ends on — border, background and padding are fixed, `className`
 * only tunes per-screen gap/alignment. */
export function ScreenFooter({
  className,
  children
}: {
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <footer
      className={cn(
        'velox-glass flex shrink-0 items-center gap-3 border-t border-t-[var(--footer-border)] px-5 py-2',
        className
      )}
    >
      {children}
    </footer>
  )
}
