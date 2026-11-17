/**
 * Highlights whose passage could not be found in the book.
 *
 * A highlight is anchored by its quote. When the quote is no longer in the
 * book (a different edition, a highlight made on text the old viewer had
 * rewritten), it can't be drawn — but it is still the reader's highlight, so
 * it is listed here with its note instead of silently disappearing. Nothing
 * is removed from the sidecar file.
 */

import { useEffect, useRef, useState } from 'react'
import { colorFor, type Annotation } from '../lib/annotations'

interface Props {
  items: Annotation[]
  /** Open the note editor for a listed highlight, anchored at a screen point. */
  onOpen?: (id: string, x: number, y: number) => void
}

export function UnplacedHighlights({ items, onOpen }: Props) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent): void => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (!items.length) return null
  const label = `${items.length} highlight${items.length === 1 ? '' : 's'} not found in this book`

  return (
    <div ref={rootRef} className="relative" data-testid="unplaced-highlights">
      <button
        onClick={() => setOpen((o) => !o)}
        className="text-[11px] px-1.5 py-0.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors tabular-nums"
        title={label}
        aria-expanded={open}
        data-testid="unplaced-highlights-toggle"
      >
        {items.length} not found
      </button>
      {open && (
        <div
          data-testid="unplaced-highlights-list"
          style={{
            position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 60, width: 340, maxHeight: 380, overflowY: 'auto',
            background: 'var(--card)', color: 'var(--card-foreground)', border: '1px solid var(--border)',
            borderRadius: 10, boxShadow: '0 8px 30px rgba(0,0,0,0.18)', padding: 10,
          }}
        >
          <p style={{ fontSize: 12, color: 'var(--muted-foreground)', margin: '0 2px 8px', lineHeight: 1.45 }}>
            These highlights are saved in your notes file, but their text isn’t in this copy of the book.
          </p>
          {items.map((a, i) => (
            <button
              key={a.id || i}
              disabled={!a.id || !onOpen}
              onClick={(e) => {
                if (!a.id || !onOpen) return
                const r = e.currentTarget.getBoundingClientRect()
                setOpen(false)
                onOpen(a.id, r.left, r.top)
              }}
              data-testid="unplaced-highlight-item"
              style={{
                display: 'block', width: '100%', textAlign: 'left', padding: '6px 8px', marginBottom: 4, borderRadius: 6,
                borderLeft: `3px solid ${colorFor(a.color)}`, background: 'transparent', cursor: a.id && onOpen ? 'pointer' : 'default',
              }}
            >
              <span style={{ display: 'block', fontSize: 12.5, lineHeight: 1.45 }}>
                {a.quote.length > 220 ? a.quote.slice(0, 220) + '…' : a.quote}
              </span>
              {a.note && (
                <span style={{ display: 'block', fontSize: 12, lineHeight: 1.4, marginTop: 3, color: 'var(--muted-foreground)' }}>
                  {a.note.length > 160 ? a.note.slice(0, 160) + '…' : a.note}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
