/**
 * An empty tab offers what you were reading in this library, with where you
 * were ("page 12 of 40", "38%"): one click continues it. Positions come from
 * scroll-memory, so they survive quitting the app.
 */
import { useEffect, useState } from 'react'
import { describePosition, recentPositions, type ViewerPosition } from '../lib/scroll-memory'
import { getFileType } from '../lib/file-types'

interface Props {
  rootDir?: string
  onOpen?: (path: string, name: string) => void
}

function ago(ms: number): string {
  const min = Math.round((Date.now() - ms) / 60000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  return d === 1 ? 'yesterday' : `${d} days ago`
}

export function ContinueReading({ rootDir, onOpen }: Props) {
  const [items, setItems] = useState<Array<{ path: string; pos: ViewerPosition }>>([])

  useEffect(() => {
    if (!rootDir) return
    let cancelled = false
    const candidates = recentPositions(rootDir, 20).filter(({ path }) => getFileType(path.split('/').pop() || ''))
    // Only files that still exist.
    window.electronAPI.listAllFiles(rootDir).then((all) => {
      if (cancelled) return
      const present = new Set(all)
      setItems(candidates.filter(({ path }) => present.has(path)).slice(0, 8))
    }).catch(() => { if (!cancelled) setItems(candidates.slice(0, 8)) })
    return () => { cancelled = true }
  }, [rootDir])

  return (
    <div className="h-full flex items-center justify-center overflow-auto">
      <div className="w-full max-w-md px-6 py-10">
        {items.length > 0 && (
          <div data-testid="continue-reading" className="mb-8">
            <div className="text-xs font-medium uppercase tracking-wide mb-2" style={{ color: 'var(--muted-foreground)' }}>
              Continue reading
            </div>
            {items.map(({ path, pos }) => {
              const name = path.split('/').pop() || path
              const where = describePosition(pos)
              return (
                <button
                  key={path}
                  onClick={() => onOpen?.(path, name)}
                  data-testid="continue-reading-item"
                  className="w-full text-left px-3 py-2 rounded-md hover:bg-secondary transition-colors"
                  title={path}
                >
                  <div className="text-sm text-foreground truncate">{name.replace(/\.(pdf|epub|md|markdown)$/i, '')}</div>
                  <div className="text-xs mt-0.5 flex items-center gap-2" style={{ color: 'var(--muted-foreground)' }}>
                    {where && <span>{where}</span>}
                    {typeof pos.progress === 'number' && pos.progress > 0.005 && (
                      <span className="inline-block h-1 w-16 rounded-full overflow-hidden" style={{ background: 'var(--border)' }}>
                        <span className="block h-full" style={{ width: `${Math.min(100, Math.round(pos.progress * 100))}%`, background: 'var(--primary)' }} />
                      </span>
                    )}
                    {pos.updatedAt && <span>{ago(pos.updatedAt)}</span>}
                  </div>
                </button>
              )
            })}
          </div>
        )}
        <p className="text-muted-foreground text-sm text-center">
          Select a file from the sidebar to start reading
        </p>
      </div>
    </div>
  )
}
