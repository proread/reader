import { useState, useCallback, useRef, useEffect } from 'react'
import appIconLight from '../../../resources/icons/icon-light.png'
import appIconDark from '../../../resources/icons/icon-dark.png'
import { FileTree, IndexStatus } from './components/FileTree'
import { ViewerPanel } from './components/ViewerPanel'
import { TerminalPanel } from './components/TerminalPanel'
import { TerminalTabView } from './components/TerminalTabView'
import { TERMINAL_THEMES, RECOMMENDED_TERMINAL_THEME, getTerminalTheme } from './lib/terminal-themes'
import { savePosition, loadPosition, touchPosition } from './lib/scroll-memory'
import { onToast, showToast } from './lib/toast'
import { TEXT_WIDTHS, TEXT_WIDTH_LABEL, isTextWidth, type TextWidth } from './lib/text-width'
import { zoomViewerIn, stepReadingZoom, stepTerminalFont, TERMINAL_FONT_DEFAULT, type ZoomDir } from './lib/zoom'
import { getFileType } from './lib/file-types'
import {
  TRAFFIC_LIGHTS_CLEARANCE,
  AUTOHIDE_TABSTRIP_PAD,
  FULLSCREEN_CHROME_OFFSET,
  BAR_REVEAL_EDGE_PX,
  BAR_HIDE_BAND_PX,
  CURSOR_POLL_MS,
} from './lib/layout-constants'

type Theme = 'dark' | 'light' | 'solarized-light' | 'soft-dark' | 'soft-light' | 'ghostty'

const THEME_STORAGE_KEY = 'proread-theme'
const VIM_MODE_KEY = 'proread-vim-mode'
const TERMINAL_THEME_KEY = 'proread-terminal-theme'
const TERMINAL_THEME_FOLLOW_KEY = 'proread-terminal-theme-follow'

const THEME_CLASSES = ['dark', 'solarized-light', 'soft-dark', 'soft-light', 'ghostty'] as const

function applyTheme(theme: Theme) {
  const el = document.documentElement
  el.classList.remove(...THEME_CLASSES)
  if (theme !== 'light') el.classList.add(theme)
}

// Greedy subsequence fuzzy match (both args lowercase). Higher = better;
// null = query is not a subsequence of target. Bonuses: +5 consecutive char,
// +3 at a word/segment start; shorter targets win ties via a small length
// penalty. Good enough for ⌘P; not full VS Code backtracking.
function fuzzyScore(query: string, target: string): number | null {
  let qi = 0
  let score = 0
  let lastMatch = -2
  for (let ti = 0; ti < target.length && qi < query.length; ti++) {
    if (target[ti] === query[qi]) {
      score += lastMatch === ti - 1 ? 5 : 1
      if (ti === 0 || '/ -_.'.includes(target[ti - 1])) score += 3
      lastMatch = ti
      qi++
    }
  }
  if (qi < query.length) return null
  return score - target.length * 0.01
}

// Obsidian-style persistent search panel living in the left sidebar. Same
// backend and query language as the palette's search mode (useLibrarySearch);
// results grouped by document with per-file counts.
function SearchPanel({ rootDir, onHit, query, setQuery, focusKey, onClose }: {
  rootDir: string | null
  onHit: (hit: SearchHit) => void
  query: string
  setQuery: (q: string) => void
  focusKey: number
  onClose: () => void
}) {
  const hits = useLibrarySearch(rootDir, query, true)
  const inputRef = useRef<HTMLInputElement>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  useEffect(() => { inputRef.current?.focus(); inputRef.current?.select() }, [focusKey])
  useEffect(() => { setCollapsed(new Set()) }, [query])

  const groups: { filePath: string; title: string; hits: SearchHit[] }[] = []
  for (const h of hits) {
    const g = groups.find(g => g.filePath === h.filePath)
    if (g) g.hits.push(h)
    else groups.push({ filePath: h.filePath, title: h.title, hits: [h] })
  }
  const toggleGroup = (fp: string) => setCollapsed(prev => {
    const next = new Set(prev)
    if (next.has(fp)) next.delete(fp)
    else next.add(fp)
    return next
  })
  const active = query.trim().length >= 2

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="px-2 pt-1 pb-1 shrink-0">
        <div className="relative">
          <svg
            width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            className="absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
          >
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return
              e.preventDefault()
              if (query) setQuery('')
              else onClose()
            }}
            placeholder="Search in files…  (path:folder)"
            className="w-full text-xs pl-7 pr-7 py-1.5 rounded-md outline-none"
            style={{ background: 'var(--background)', border: '1px solid var(--border)', color: 'var(--foreground)' }}
          />
          <button
            onClick={() => {
              if (query) { setQuery(''); inputRef.current?.focus() }
              else onClose()
            }}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-secondary"
            title={query ? 'Clear search' : 'Close search'}
          >
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
        {active && (
          <div className="px-1 pt-1.5 pb-0.5 text-[11px] text-muted-foreground">
            {hits.length === 0 ? 'No results' : `${hits.length} result${hits.length === 1 ? '' : 's'} in ${groups.length} file${groups.length === 1 ? '' : 's'}`}
          </div>
        )}
      </div>
      <div className="flex-1 overflow-auto px-2 pb-2">
        {groups.map(g => {
          const isCollapsed = collapsed.has(g.filePath)
          return (
            <div key={g.filePath} className="mb-1">
              <div
                className="w-full flex items-center gap-1 pl-0.5 pr-1.5 rounded-md hover:bg-accent"
                style={{ background: 'var(--secondary)' }}
              >
                <button
                  onClick={() => toggleGroup(g.filePath)}
                  className="shrink-0 p-1 rounded hover:bg-secondary text-muted-foreground"
                  title={isCollapsed ? 'Expand results' : 'Collapse results'}
                >
                  <svg
                    width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                    className={`transition-transform ${isCollapsed ? '-rotate-90' : ''}`}
                  >
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </button>
                <button
                  onClick={() => onHit(g.hits[0])}
                  className="flex-1 min-w-0 flex items-center gap-2 py-1 text-xs font-medium text-left"
                  title={g.filePath}
                >
                  <span className="truncate text-foreground flex-1">{g.title}</span>
                  <span className="text-muted-foreground shrink-0 text-[11px]">{g.hits.length}</span>
                </button>
              </div>
              {!isCollapsed && g.hits.map(h => (
                <button
                  key={`${h.docHash}:${h.blockId}`}
                  onClick={() => onHit(h)}
                  className="w-full text-left px-2 py-1.5 mt-0.5 text-[11px] leading-snug rounded-md hover:bg-accent text-muted-foreground"
                  style={{ background: 'var(--background)', border: '1px solid var(--border)' }}
                >
                  {h.page != null && <span className="text-[10px] mr-1 opacity-70">p.{h.page}</span>}
                  {renderSnippet(h.snippet)}
                </button>
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}

// Chrome-style auto-hide for a TabStrip: the row leaves the layout entirely
// (the document gets the space) and a thin sliver at the pane's top edge
// reveals the strip as an overlay on hover. The hidden strip is NOT rendered
// at all (not merely opacity-0): its window-drag region would otherwise sit
// invisibly over the toolbar underneath and swallow clicks.
function HoverRevealTabs({ children }: { children: React.ReactNode }) {
  const [shown, setShown] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  // In macOS fullscreen the native title-bar reveal overlays the window top;
  // shift the bar below it. Truth comes from the same poll as the cursor —
  // event-based fullscreen state went stale across dev reloads and left the
  // offset applied in windowed mode.
  const [topOffset, setTopOffset] = useState(0)
  // Poll the OS cursor position (via main) instead of DOM mouse events: the
  // bar and the toolbars under it are window-drag regions, which swallow
  // mouse events at the OS level, and macOS fullscreen chrome eats the rest.
  // Every event-based version of this hid or failed to reveal unpredictably.
  // Chrome semantics: reveal near the top edge, keep while the cursor is in
  // the bar or a grace band under it, hide once clearly below or outside.
  const shownRef = useRef(false)
  shownRef.current = shown
  useEffect(() => {
    let alive = true
    const tick = async () => {
      try {
        const { inWindow, x, y, fullscreen } = await window.electronAPI.getCursorInWindow()
        if (!alive) return
        const offset = fullscreen ? FULLSCREEN_CHROME_OFFSET : 0
        setTopOffset(offset)
        // Horizontal scope: only the center panes reveal the strips — hovering
        // the sidebar or terminal headers should not. The overlay's own rect
        // IS the center region, so measure it instead of duplicating widths.
        const rect = rootRef.current?.getBoundingClientRect()
        const inX = !!rect && x >= rect.left - 8 && x <= rect.right + 8
        if (!inWindow) setShown(false)
        else if (y <= BAR_REVEAL_EDGE_PX && inX) setShown(true)
        else if (shownRef.current && (y > offset + BAR_HIDE_BAND_PX || !inX)) setShown(false)
      } catch {}
    }
    const id = setInterval(tick, CURSOR_POLL_MS)
    return () => { alive = false; clearInterval(id) }
  }, [])
  return (
    <div ref={rootRef} className="no-drag absolute top-0 left-0 right-0 z-40" style={shown ? undefined : { height: 6 }}>
      {shown && (
        <div className="shadow-lg" style={{ animation: 'proread-bar-slide 160ms ease-out', marginTop: topOffset }}>
          {children}
        </div>
      )}
    </div>
  )
}

// ⌘F in-document find over a DOM container (markdown preview, the current
// EPUB chapter, html/text views). Matches are painted with the CSS Custom
// Highlight API — the same mechanism the read-aloud word highlighter uses —
// so no DOM mutation happens. PDFs don't use this (their pages are
// virtualized out of the DOM); ⌘F there routes to a doc-scoped library search.
function FindBar({ containerRef, onClose }: {
  containerRef: React.RefObject<HTMLDivElement | null>
  onClose: () => void
}) {
  const [q, setQ] = useState('')
  const [idx, setIdx] = useState(0)
  const [count, setCount] = useState(0)
  const rangesRef = useRef<Range[]>([])
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => { inputRef.current?.focus() }, [])

  const highlights: Map<string, unknown> | undefined = (CSS as any).highlights
  const clearHighlights = () => {
    highlights?.delete('proread-find')
    highlights?.delete('proread-find-active')
  }

  useEffect(() => {
    clearHighlights()
    rangesRef.current = []
    const root = containerRef.current
    if (!root || q.length < 2 || !highlights) { setCount(0); setIdx(0); return }
    const needle = q.toLowerCase()
    const ranges: Range[] = []
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let node: Node | null
    while ((node = walker.nextNode()) && ranges.length < 1000) {
      const lower = (node.textContent || '').toLowerCase()
      let i = 0
      while ((i = lower.indexOf(needle, i)) !== -1 && ranges.length < 1000) {
        const r = new Range()
        r.setStart(node, i)
        r.setEnd(node, i + needle.length)
        ranges.push(r)
        i += needle.length
      }
    }
    rangesRef.current = ranges
    setCount(ranges.length)
    setIdx(0)
    if (ranges.length) highlights.set('proread-find', new (window as any).Highlight(...ranges))
  }, [q])

  useEffect(() => {
    if (!highlights) return
    const ranges = rangesRef.current
    if (!ranges.length) { highlights.delete('proread-find-active'); return }
    const r = ranges[Math.min(idx, ranges.length - 1)]
    highlights.set('proread-find-active', new (window as any).Highlight(r))
    ;(r.startContainer.parentElement as HTMLElement | null)?.scrollIntoView({ block: 'center' })
  }, [idx, count])

  useEffect(() => () => clearHighlights(), [])

  const step = (d: number) => setIdx(i => (count ? (i + d + count) % count : 0))

  return (
    <div
      className="no-drag absolute right-4 z-40 flex items-center gap-1.5 px-2 py-1 rounded-md shadow-lg"
      style={{ top: 36, background: 'var(--card)', color: 'var(--card-foreground)', border: '1px solid var(--border)' }}
    >
      <input
        ref={inputRef}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); onClose() }
          else if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1) }
        }}
        placeholder="Find in document…"
        className="bg-transparent outline-none text-xs w-44"
        style={{ color: 'var(--foreground)' }}
      />
      <span className="text-[10px] tabular-nums" style={{ color: 'var(--muted-foreground)' }}>
        {count ? `${Math.min(idx + 1, count)}/${count}` : q.length >= 2 ? '0/0' : ''}
      </span>
      <button onClick={() => step(-1)} className="p-0.5 rounded hover:bg-secondary" title="Previous (⇧↩)">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="18 15 12 9 6 15" /></svg>
      </button>
      <button onClick={() => step(1)} className="p-0.5 rounded hover:bg-secondary" title="Next (↩)">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9" /></svg>
      </button>
      <button onClick={onClose} className="p-0.5 rounded hover:bg-secondary" title="Close (Esc)">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
      </button>
    </div>
  )
}

// Obsidian-style tab strip for one split panel. Always visible so the + button
// is reachable even with a single tab.
function TabStrip({ tabs, active, onSelect, onClose, onNew, onPopOut, padLeft }: {
  tabs: Tab[]
  active: number
  onSelect: (i: number) => void
  onClose: (i: number) => void
  onNew: () => void
  onPopOut?: (i: number) => void
  padLeft?: number
}) {
  const [menu, setMenu] = useState<{ x: number; y: number; i: number } | null>(null)
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', close)
    }
  }, [menu])
  const menuItems = menu ? [
    ...(onPopOut && tabs[menu.i]?.file && tabs[menu.i].file!.type !== 'terminal'
      ? [{ label: 'Move to New Window', keys: '⌘K O', run: () => onPopOut(menu.i) }]
      : []),
    { label: 'Close Tab', keys: menu.i === active ? '⌘W' : '', run: () => onClose(menu.i) },
  ] : []
  return (
    <>
    {menu && (
      <div
        data-testid="tab-context-menu"
        className="no-drag fixed z-[9999] min-w-[200px] rounded-md py-1 text-[12px]"
        style={{ left: menu.x, top: menu.y, background: 'var(--card)', color: 'var(--card-foreground)', border: '1px solid var(--border)', boxShadow: '0 8px 30px rgba(0,0,0,0.35)' }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {menuItems.map((it) => (
          <button
            key={it.label}
            onClick={() => { setMenu(null); it.run() }}
            className="w-full flex items-center justify-between gap-6 px-3 py-1 text-left hover:bg-secondary"
          >
            <span>{it.label}</span>
            {it.keys && <span style={{ color: 'var(--muted-foreground)' }}>{it.keys}</span>}
          </button>
        ))}
      </div>
    )}
    <div
      className="drag-region h-8 flex items-end px-2 pt-0.5 shrink-0"
      style={{
        background: 'var(--sidebar)',
        boxShadow: 'inset 0 -1px 0 0 var(--border)',
        ...(padLeft ? { paddingLeft: padLeft } : {}),
      }}
    >
      {tabs.map((t, i) => (
        <div
          key={i}
          onClick={() => onSelect(i)}
          onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, i }) }}
          title={t.file?.path}
          className={`no-drag group relative flex items-center gap-1 pl-2.5 pr-1 h-[26px] rounded-t-md text-[11px] cursor-default min-w-0 max-w-[170px] ${
            i === active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
          }`}
          style={
            i === active
              ? {
                  background: 'var(--background)',
                  border: '1px solid var(--border)',
                  borderBottom: 'none',
                }
              : undefined
          }
        >
          {/* Inactive tabs get a divider on their right, Obsidian-style, unless
              they sit next to the active tab. */}
          {i !== active && i + 1 !== active && i + 1 < tabs.length && (
            <span className="absolute right-0 top-2 bottom-2 w-px" style={{ background: 'var(--border)' }} />
          )}
          <span className="truncate">{t.file ? t.file.name : 'New tab'}</span>
          <button
            onClick={(e) => { e.stopPropagation(); onClose(i) }}
            className={`p-0.5 rounded hover:bg-secondary shrink-0 transition-opacity ${i === active ? '' : 'opacity-0 group-hover:opacity-100'}`}
            title="Close tab"
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      ))}
      <button
        onClick={onNew}
        className="no-drag p-1 mb-0.5 ml-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors shrink-0"
        title="New tab"
      >
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
      </button>
    </div>
    </>
  )
}

// Chrome-style back/forward arrows — always visible, greyed when their stack
// is empty.
function NavArrows({ canBack, canForward, onBack, onForward }: {
  canBack: boolean
  canForward: boolean
  onBack: () => void
  onForward: () => void
}) {
  const base = 'no-drag nav-btn p-1 rounded'
  const on = 'text-muted-foreground'
  const off = 'text-muted-foreground/30 cursor-default'
  return (
    <>
      <button onClick={onBack} disabled={!canBack} title="Back (⌘[)" className={`${base} ${canBack ? on : off}`}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <line x1="19" y1="12" x2="5" y2="12" />
          <polyline points="12 19 5 12 12 5" />
        </svg>
      </button>
      <button onClick={onForward} disabled={!canForward} title="Forward (⌘])" className={`${base} ${canForward ? on : off}`}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <line x1="5" y1="12" x2="19" y2="12" />
          <polyline points="12 5 19 12 12 19" />
        </svg>
      </button>
    </>
  )
}

// Right-panel (terminal) toggle glyph — mirror of SidebarToggleIcon.
function TerminalToggleIcon({ open }: { open: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      {open ? (
        <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4z" fill="currentColor" stroke="none" />
      ) : (
        <line x1="15" y1="3" x2="15" y2="21" />
      )}
    </svg>
  )
}

// Sidebar toggle glyph (Obsidian-style): panel outline with the left pane
// filled — deliberately distinct from the split-view icon's plain center line.
function SidebarToggleIcon({ open }: { open: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      {open ? (
        <path d="M5 3h4v18H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" fill="currentColor" stroke="none" />
      ) : (
        <line x1="9" y1="3" x2="9" y2="21" />
      )}
    </svg>
  )
}

/** Preview header: the text width, cycling Narrow → Medium → Wide → Full width. */
function TextWidthButton({ value, onChange }: { value: TextWidth; onChange: (w: TextWidth) => void }) {
  const next = TEXT_WIDTHS[(TEXT_WIDTHS.indexOf(value) + 1) % TEXT_WIDTHS.length]
  return (
    <button
      onClick={() => onChange(next)}
      className="px-2 py-0.5 rounded text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1"
      title={`Text width: ${TEXT_WIDTH_LABEL[value]} — click for ${TEXT_WIDTH_LABEL[next]} (also View → Text Width)`}
      data-testid="text-width-toggle"
      data-value={value}
    >
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="7 8 3 12 7 16" /><polyline points="17 8 21 12 17 16" /><line x1="3" y1="12" x2="21" y2="12" />
      </svg>
      {TEXT_WIDTH_LABEL[value]}
    </button>
  )
}

interface OpenFile {
  path: string
  name: string
  type: string
  /** Open a PDF at this page instead of the remembered position (new-tab links). */
  initialPage?: number
  /** Bumped on history restores so a same-file PDF remounts at the target page. */
  navSeq?: number
  /** Terminal tabs: the id of this tab's PTY. */
  ptyId?: number
  weblinkData?: { url: string; type: string; title: string; indexHash: string; videoId?: string }
}

type PendingCitationTarget =
  | { kind: 'pdf'; filePath?: string; page: number; bbox: [number, number, number, number] }
  | { kind: 'epub'; filePath?: string; chunkFile: string; divId?: string; hash?: string; blockId?: string; text?: string; href?: string }

interface EpubCitationTarget {
  chunkFile: string
  divId?: string
  requestId: number
  /** For the EPUB reader view, which finds the passage by its text. */
  hash?: string
  blockId?: string
  text?: string
  href?: string
}

const RECENT_FOLDERS_KEY = 'proread-recent-folders'
const LAST_FOLDER_KEY = 'proread-last-folder'

// Cache for recent folders (loaded from DB asynchronously)
let recentFoldersCache: string[] = []

async function loadRecentFolders(): Promise<string[]> {
  try {
    const val = await window.electronAPI.getSetting(RECENT_FOLDERS_KEY)
    recentFoldersCache = val ? JSON.parse(val) : []
  } catch { recentFoldersCache = [] }
  return recentFoldersCache
}

function getRecentFolders(): string[] {
  return recentFoldersCache
}

async function addRecentFolder(path: string) {
  await loadRecentFolders()
  const recent = recentFoldersCache.filter(f => f !== path)
  recent.unshift(path)
  recentFoldersCache = recent.slice(0, 10)
  window.electronAPI.setSetting(RECENT_FOLDERS_KEY, JSON.stringify(recentFoldersCache))
  window.electronAPI.setSetting(LAST_FOLDER_KEY, path)
}

// --- Command Palette ---
type PaletteMode = 'root' | 'theme' | 'terminal-theme' | 'folder' | 'file' | 'search'

/** One retraceable location: a file plus where in it the reader was. */
type HistoryLoc = { file: OpenFile; page?: number; scrollTop?: number; /** EPUB position (serialized Locator). */ locator?: string }
/** A pane tab: its buffer plus Chrome-style back/forward location stacks. */
type Tab = { file: OpenFile | null; back: HistoryLoc[]; forward: HistoryLoc[] }
const emptyTab = (): Tab => ({ file: null, back: [], forward: [] })

// --- Tab session persistence (per library, survives restarts/releases) ---
// Low fidelity on purpose: paths and tab order only. Terminals restore as
// fresh shells; weblinks re-read their JSON; history stacks are not kept.
type SavedTab = { kind: 'file'; path: string; name: string } | { kind: 'terminal' } | { kind: 'empty' }
type SavedSession = { tabs1: SavedTab[]; active1: number; tabs2: SavedTab[]; active2: number; split: boolean }
const sessionKey = (rootDir: string) => `proread-session::${rootDir}`
function serializeTabs(tabs: Tab[]): SavedTab[] {
  return tabs.map((t) => {
    if (!t.file) return { kind: 'empty' as const }
    if (t.file.type === 'terminal') return { kind: 'terminal' as const }
    // Weblink-backed files reopen from the .weblink path, so save that.
    return { kind: 'file' as const, path: t.file.path, name: t.file.path.split('/').pop() || t.file.name }
  })
}

type SearchHit = {
  docHash: string
  title: string
  filePath: string
  blockId: string
  page?: number
  snippet: string
  text: string
  score: number
}

/**
 * Shared full-text search backend for every search UI (palette mode and the
 * sidebar panel): debounced FTS queries, a `path:foo` token that restricts
 * hits to files whose path contains "foo", and a quoted-terms retry when the
 * raw query is malformed FTS syntax.
 */
function useLibrarySearch(rootDir: string | null, rawQuery: string, active: boolean): SearchHit[] {
  const [hits, setHits] = useState<SearchHit[]>([])
  useEffect(() => {
    if (!active || !rootDir) { setHits([]); return }
    const parts = rawQuery.trim().split(/\s+/).filter(Boolean)
    const pathTok = parts.find(p => p.toLowerCase().startsWith('path:'))?.slice(5)
    const fts = parts.filter(p => !p.toLowerCase().startsWith('path:')).join(' ')
    if (fts.length < 2) { setHits([]); return }
    let cancelled = false
    const t = setTimeout(async () => {
      const opts = { limit: 50, ...(pathTok ? { doc: pathTok } : {}) }
      let res = await window.electronAPI.searchLibrary(rootDir, fts, opts)
      if (res.error) {
        const sanitized = fts.split(/\s+/).map(w => `"${w.replace(/"/g, '')}"`).join(' ')
        res = await window.electronAPI.searchLibrary(rootDir, sanitized, opts)
      }
      if (!cancelled) setHits(res.hits || [])
    }, 200)
    return () => { cancelled = true; clearTimeout(t) }
  }, [rootDir, rawQuery, active])
  return hits
}

/** Bold the «marked» fragments FTS snippets use for the matched terms. */
function renderSnippet(snippet: string): React.ReactNode {
  const parts = snippet.split(/«([^»]*)»/)
  return parts.map((p, i) =>
    i % 2 ? <span key={i} style={{ fontWeight: 600, color: 'var(--foreground)' }}>{p}</span> : p
  )
}

interface PaletteItem {
  id: string
  label: string
  detail?: string
  action: () => void
}

function CommandPalette({
  open,
  onClose,
  mode,
  setMode,
  theme,
  setTheme,
  rootDir,
  switchToFolder,
  openNewFolder,
  allFiles,
  onFileSelect,
  leftCollapsed,
  rightCollapsed,
  toggleLeft,
  toggleRight,
  zenMode,
  toggleZen,
  toggleTerminalFullscreen,
  terminalThemeId,
  terminalThemeFollow,
  selectTerminalTheme,
  toggleTerminalThemeFollow,
  openBrowser,
  openSettings,
  openNewTab,
  onSearchHit,
  openAddUrl,
  openTerminalTab,
  openDailyNote,
  restoreTabs,
  refreshFiles,
  openFolderInNewWindow,
  popOutActiveTab,
  isPopout,
}: {
  open: boolean
  onClose: () => void
  mode: PaletteMode
  setMode: (m: PaletteMode) => void
  theme: Theme
  setTheme: (t: Theme) => void
  rootDir: string | null
  switchToFolder: (path: string) => void
  openNewFolder: () => void
  allFiles: string[]
  onFileSelect: (path: string, name: string) => void
  leftCollapsed: boolean
  rightCollapsed: boolean
  toggleLeft: () => void
  toggleRight: () => void
  zenMode: boolean
  toggleZen: () => void
  toggleTerminalFullscreen: () => void
  terminalThemeId: string
  terminalThemeFollow: boolean
  selectTerminalTheme: (id: string) => void
  toggleTerminalThemeFollow: () => void
  openBrowser: (url?: string) => void
  openSettings: () => void
  openNewTab: () => void
  onSearchHit: (hit: SearchHit) => void
  openAddUrl: () => void
  openTerminalTab: () => void
  openDailyNote: (offsetDays?: number) => void
  restoreTabs: () => void
  refreshFiles: () => void
  openFolderInNewWindow: () => void
  popOutActiveTab: () => void
  isPopout: boolean
}) {
  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    // Clear on close as well as open, so a reopened palette never shows (or
    // appends fresh typing to) the previous query for its first frame.
    setQuery('')
    setSelectedIndex(0)
    if (open) setTimeout(() => inputRef.current?.focus(), 0)
  }, [open, mode])

  // Full-text search mode shares its backend with the sidebar SearchPanel.
  const searchHits = useLibrarySearch(rootDir, query, open && mode === 'search')
  useEffect(() => { if (mode === 'search') setSelectedIndex(0) }, [searchHits, mode])

  if (!open) return null

  const items: PaletteItem[] = []

  if (mode === 'root') {
    items.push(
      { id: 'open-file', label: 'Open File', detail: '⌘P', action: () => { setMode('file'); setQuery('') } },
      { id: 'search', label: 'Search in Files', detail: 'Full-text (⌘⇧F opens the sidebar panel)', action: () => { setMode('search'); setQuery('') } },
      { id: 'open-browser', label: 'Open Browser', detail: 'Browse the web (logins persist)', action: () => { openBrowser(); onClose() } },
      { id: 'add-url', label: 'Add Web Article or YouTube Video', detail: 'Save a URL into the library and index it', action: () => { openAddUrl(); onClose() } },
      { id: 'theme', label: 'Change Theme', detail: `Current: ${theme}`, action: () => { setMode('theme'); setQuery('') } },
      { id: 'terminal-theme', label: 'Change Terminal Theme', detail: `Current: ${terminalThemeId}${terminalThemeFollow ? ' (auto)' : ''}`, action: () => { setMode('terminal-theme'); setQuery('') } },
      { id: 'folder', label: 'Switch Folder', detail: rootDir ? rootDir.split('/').pop() : 'None', action: () => { setMode('folder'); setQuery('') } },
      { id: 'open-folder', label: 'Open New Folder...', action: () => { onClose(); openNewFolder() } },
      ...(rootDir ? [{
        id: 'regen-agents',
        label: 'Regenerate AI Agent Files',
        detail: 'CLAUDE.md / AGENTS.md / GEMINI.md',
        action: () => {
          window.electronAPI.regenerateAgentFiles(rootDir)
          onClose()
        },
      }] : []),
      { id: 'toggle-sidebar', label: leftCollapsed ? 'Show File Tree' : 'Hide File Tree', detail: '⌘B', action: () => { toggleLeft(); onClose() } },
      { id: 'toggle-agent', label: rightCollapsed ? 'Show Agent Panel' : 'Hide Agent Panel', detail: '⌘L', action: () => { toggleRight(); onClose() } },
      { id: 'toggle-zen', label: zenMode ? 'Disable Zen Mode' : 'Enable Zen Mode', detail: '⌘K Z', action: () => { toggleZen(); onClose() } },
      { id: 'terminal-fullscreen', label: 'Terminal Fullscreen', detail: '⌘⇧J', action: () => { toggleTerminalFullscreen(); onClose() } },
      { id: 'settings', label: 'Open Settings', detail: '⌘, — also in the Proread menu', action: () => { openSettings(); onClose() } },
      { id: 'settings-json', label: 'Open settings.json', detail: 'Hand-editable config; changes apply live', action: async () => { const p = await window.electronAPI.openConfigFile(); onFileSelect(p, 'settings.json'); onClose() } },
      { id: 'new-tab', label: 'New Tab', detail: 'In the active panel (middle-click a file opens it in a new tab)', action: () => { openNewTab(); onClose() } },
      { id: 'new-terminal-tab', label: 'New Terminal Tab', detail: 'A shell in the reading pane (nvim, git, agents)', action: () => { openTerminalTab(); onClose() } },
      { id: 'daily-note', label: 'Open Daily Note', detail: "Today's note in daily_notes/ (created if missing, never overwritten)", action: () => { openDailyNote(); onClose() } },
      { id: 'daily-note-yesterday', label: "Open Yesterday's Daily Note", detail: 'daily_notes/ (created if missing, never overwritten)', action: () => { openDailyNote(-1); onClose() } },
      { id: 'daily-note-tomorrow', label: "Open Tomorrow's Daily Note", detail: 'daily_notes/ (created if missing, never overwritten)', action: () => { openDailyNote(1); onClose() } },
      { id: 'refresh-files', label: 'Refresh Files', detail: 'Re-read the file tree from disk', action: () => { refreshFiles(); onClose() } },
      { id: 'restore-tabs', label: 'Restore Tabs (⌘⇧T)', detail: 'Reopen the tabs from your last session in this folder (terminals restart fresh)', action: () => { restoreTabs(); onClose() } },
      { id: 'new-window', label: 'New Window', detail: '⌘⇧N — another folder, side by side', action: () => { void window.electronAPI.newWindow(); onClose() } },
      { id: 'open-folder-new-window', label: 'Open Folder in New Window...', detail: 'A folder already open just comes to the front', action: () => { onClose(); openFolderInNewWindow() } },
      { id: 'move-tab-new-window', label: 'Move Tab to New Window', detail: '⌘K O — a popout window on this library', action: () => { onClose(); popOutActiveTab() } },
    )
    if (isPopout) {
      // A popout has no tree, terminal panel or session of its own.
      const hidden = new Set(['folder', 'open-folder', 'toggle-sidebar', 'toggle-agent', 'terminal-fullscreen', 'restore-tabs', 'regen-agents'])
      for (let i = items.length - 1; i >= 0; i--) if (hidden.has(items[i].id)) items.splice(i, 1)
    }
  } else if (mode === 'file') {
    const viewable = allFiles.filter(f => getFileType(f.split('/').pop() || '') !== null)
    // Fuzzy-match on the full relative path (VS Code ⌘P style): the query is a
    // subsequence, with bonuses for consecutive runs, word/segment starts, and
    // basename hits. Score+sort BEFORE capping so nothing beyond the cap is
    // unfindable.
    const fq = query.trim().toLowerCase().replace(/\s+/g, '')
    let matches: string[]
    if (!fq) {
      matches = viewable
    } else {
      matches = viewable
        .map(f => {
          const rel = (rootDir ? f.slice(rootDir.length + 1) : f).toLowerCase()
          const base = rel.split('/').pop() || rel
          const baseScore = fuzzyScore(fq, base)
          const relScore = fuzzyScore(fq, rel)
          const score = Math.max(baseScore === null ? -Infinity : baseScore + 10, relScore === null ? -Infinity : relScore)
          return { f, score }
        })
        .filter(m => m.score !== -Infinity)
        .sort((a, b) => b.score - a.score)
        .map(m => m.f)
    }
    for (const f of matches.slice(0, 200)) {
      const rel = rootDir ? f.slice(rootDir.length + 1) : f
      const name = f.split('/').pop() || f
      items.push({
        id: f,
        label: name,
        detail: rel !== name ? rel.split('/').slice(0, -1).join('/') : undefined,
        action: () => { onFileSelect(f, name); onClose() },
      })
    }
  } else if (mode === 'theme') {
    const themes: { value: Theme; label: string }[] = [
      { value: 'light', label: 'Light' },
      { value: 'dark', label: 'Dark' },
      { value: 'soft-light', label: 'Soft Light' },
      { value: 'soft-dark', label: 'Soft Dark' },
      { value: 'solarized-light', label: 'Solarized Light' },
      { value: 'ghostty', label: 'Ghostty' },
    ]
    for (const t of themes) {
      items.push({
        id: t.value,
        label: t.label,
        detail: t.value === theme ? 'Active' : undefined,
        action: () => { setTheme(t.value); onClose() },
      })
    }
  } else if (mode === 'terminal-theme') {
    items.push({
      id: 'follow-app-theme',
      label: terminalThemeFollow ? 'Match App Theme: On' : 'Match App Theme: Off',
      detail: 'Use the recommended terminal theme for the current app theme',
      action: () => { toggleTerminalThemeFollow(); onClose() },
    })
    for (const t of TERMINAL_THEMES) {
      items.push({
        id: t.id,
        label: t.label,
        detail: t.id === terminalThemeId ? (terminalThemeFollow ? 'Active (auto)' : 'Active') : undefined,
        action: () => { selectTerminalTheme(t.id); onClose() },
      })
    }
  } else if (mode === 'folder') {
    const folders = getRecentFolders()
    for (const f of folders) {
      items.push({
        id: f,
        label: f.split('/').pop() || f,
        detail: f === rootDir ? 'Current' : f.split('/').slice(-2, -1)[0],
        action: () => { switchToFolder(f); onClose() },
      })
    }
    items.push({ id: 'open-new', label: 'Open New Folder...', action: () => { onClose(); openNewFolder() } })
  } else if (mode === 'search') {
    for (const hit of searchHits) {
      const rel = rootDir && hit.filePath.startsWith(rootDir) ? hit.filePath.slice(rootDir.length + 1) : hit.filePath
      items.push({
        id: `${hit.docHash}:${hit.blockId}`,
        label: `${hit.title}${hit.page ? ` · p.${hit.page}` : ''}`,
        detail: `${hit.snippet}  —  ${rel}`,
        action: () => { onSearchHit(hit); onClose() },
      })
    }
  }

  const q = query.toLowerCase()
  // Search and file modes filter their own items; don't re-filter them.
  const filtered = mode === 'search' || mode === 'file' ? items : q ? items.filter(i => i.label.toLowerCase().includes(q) || (i.detail || '').toLowerCase().includes(q)) : items

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (mode !== 'root' && mode !== 'file') { setMode('root'); setQuery(''); setSelectedIndex(0) }
      else onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelectedIndex(i => (i + 1) % filtered.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelectedIndex(i => (i - 1 + filtered.length) % filtered.length)
    } else if (e.key === 'Enter' && filtered.length > 0) {
      filtered[selectedIndex]?.action()
    }
  }

  // Reset selection when query changes
  const handleQueryChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setQuery(e.target.value)
    setSelectedIndex(0)
  }

  const title = mode === 'root' ? '' : mode === 'file' ? '' : mode === 'search' ? 'Search' : mode === 'theme' ? 'Theme' : mode === 'terminal-theme' ? 'Terminal Theme' : 'Switch Folder'

  // Use inline styles with CSS vars so it works in all themes
  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 99999,
        display: 'flex', justifyContent: 'center', paddingTop: '18vh',
        background: 'rgba(0,0,0,0.5)',
      }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div
        style={{
          width: 420, maxHeight: 360, height: 'fit-content',
          borderRadius: 8,
          background: 'var(--card)',
          color: 'var(--card-foreground)',
          border: '1px solid var(--border)',
          boxShadow: '0 16px 70px rgba(0,0,0,0.4)',
          display: 'flex', flexDirection: 'column',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{
          display: 'flex', alignItems: 'center', gap: 8,
          padding: '0 12px',
          borderBottom: '1px solid var(--border)',
        }}>
          {mode !== 'root' && (
            <button
              onClick={() => { setMode('root'); setQuery(''); setSelectedIndex(0) }}
              style={{ color: 'var(--muted-foreground)', fontSize: 13, background: 'none', border: 'none', cursor: 'pointer', padding: '0 2px' }}
            >
              ←
            </button>
          )}
          {title && (
            <span style={{ fontSize: 10, fontWeight: 500, color: 'var(--muted-foreground)', textTransform: 'uppercase', letterSpacing: '0.05em', flexShrink: 0 }}>
              {title}
            </span>
          )}
          <input
            ref={inputRef}
            value={query}
            onChange={handleQueryChange}
            onKeyDown={handleKeyDown}
            placeholder={mode === 'root' ? 'Type a command...' : mode === 'file' ? 'Search files by name...' : mode === 'search' ? 'Search in files…  (path:folder restricts)' : 'Filter...'}
            style={{
              flex: 1, background: 'transparent', fontSize: 13,
              color: 'var(--foreground)',
              outline: 'none', border: 'none',
              padding: '10px 0',
            }}
            autoFocus
          />
        </div>
        <div style={{ overflowY: 'auto', padding: '4px 0' }}>
          {filtered.length === 0 && (
            <div style={{ padding: '16px 12px', fontSize: 12, color: 'var(--muted-foreground)', textAlign: 'center' }}>No results</div>
          )}
          {filtered.map((item, i) => (
            <button
              key={item.id}
              onClick={item.action}
              onMouseEnter={() => setSelectedIndex(i)}
              style={{
                width: '100%', textAlign: 'left',
                padding: '8px 12px',
                fontSize: 13,
                color: 'var(--foreground)',
                background: i === selectedIndex ? 'var(--accent)' : 'transparent',
                border: 'none', cursor: 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
              }}
            >
              <span style={{ flexShrink: 0, maxWidth: '70%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.label}</span>
              {item.detail && <span style={{ flex: 1, minWidth: 0, textAlign: 'right', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 10, color: 'var(--muted-foreground)' }}>{item.detail}</span>}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

// --- Settings Modal (API keys, theme) ---
function SettingsModal({ open, onClose, theme, setTheme, vimEnabled, setVimEnabled, terminalThemeId, terminalThemeFollow, onSelectTerminalTheme, onToggleTerminalThemeFollow, tabsAutoHide, appIcon, configError, onOpenConfigFile }: {
  open: boolean
  onClose: () => void
  theme: Theme
  setTheme: (t: Theme) => void
  vimEnabled: boolean
  setVimEnabled: (v: boolean) => void
  terminalThemeId: string
  terminalThemeFollow: boolean
  onSelectTerminalTheme: (id: string) => void
  onToggleTerminalThemeFollow: () => void
  tabsAutoHide: boolean
  appIcon: 'light' | 'dark'
  configError: string | null
  onOpenConfigFile: () => void
}) {
  const [keys, setKeys] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState<string | null>(null)
  const [editValue, setEditValue] = useState('')
  const [saved, setSaved] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (open) {
      // settings.json is canonical; the old SQLite entry backfills the display
      // for users who saved a key before the config store existed.
      Promise.all([window.electronAPI.getConfig(), window.electronAPI.getApiKeys()]).then(([cfg, legacy]) => {
        const fromConfig = String(cfg.config['speech.unrealSpeechApiKey'] || '')
        setKeys({ unrealspeech: fromConfig || legacy['unrealspeech'] || '' })
      })
      setSaved(null)
    }
  }, [open])

  // The app's only API key: read-aloud. Terminal agents bring their own auth,
  // so no other provider keys are collected. Stored in settings.json.
  const providers = [
    { id: 'unrealspeech', label: 'Unreal Speech (read aloud)', env: 'speech.unrealSpeechApiKey' },
  ]

  
  useEffect(() => {
    if (editing) setTimeout(() => inputRef.current?.focus(), 50)
  }, [editing])

  // Escape closes, like every other overlay (the key editor handles its own
  // Escape first, so only close when no key is being edited).
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editing) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, editing, onClose])

  if (!open) return null

  const handleSave = async (provider: string) => {
    if (!editValue.trim()) return
    const res = await window.electronAPI.setConfigKey('speech.unrealSpeechApiKey', editValue.trim())
    if (!res.ok) { if (res.error) showToast('Could not save setting', res.error); return }
    setKeys(prev => ({ ...prev, [provider]: editValue.trim() }))
    setEditing(null)
    setEditValue('')
    setSaved(provider)
    setTimeout(() => setSaved(null), 2000)
  }

  const mask = (key: string) => key ? key.slice(0, 4) + '•'.repeat(Math.min(20, key.length - 4)) : ''

  return (
    <div
      style={{ position: 'fixed', inset: 0, zIndex: 99999, display: 'flex', justifyContent: 'center', paddingTop: '12vh', background: 'rgba(0,0,0,0.5)' }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div
        style={{
          width: 460, maxHeight: 500, height: 'fit-content',
          borderRadius: 8, background: 'var(--card)', color: 'var(--card-foreground)',
          border: '1px solid var(--border)', boxShadow: '0 16px 70px rgba(0,0,0,0.4)',
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
          <span style={{ fontSize: 14, fontWeight: 600 }}>Settings</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              onClick={onOpenConfigFile}
              style={{
                padding: '3px 10px', fontSize: 11, borderRadius: 4, cursor: 'pointer',
                border: '1px solid var(--border)', background: 'var(--secondary)', color: 'var(--secondary-foreground)',
              }}
              title="Every setting, documented, in a hand-editable file. Edits apply live; a syntax error falls back to defaults and is never overwritten."
            >
              Open settings.json
            </button>
            <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted-foreground)', fontSize: 16 }}>×</button>
          </div>
        </div>
        {configError && (
          <div style={{ padding: '8px 16px', fontSize: 11, color: 'var(--destructive, #c0392b)', borderBottom: '1px solid var(--border)' }}>
            settings.json has an error and defaults are in use: {configError}
          </div>
        )}

        <div style={{ padding: '16px', overflowY: 'auto' }}>
          {/* Theme */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted-foreground)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Theme</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {([
                ['dark', 'Dark'],
                ['light', 'Light'],
                ['soft-dark', 'Soft Dark'],
                ['soft-light', 'Soft Light'],
                ['solarized-light', 'Solarized'],
                ['ghostty', 'Ghostty'],
              ] as const).map(([value, label]) => (
                <button
                  key={value}
                  onClick={() => setTheme(value)}
                  style={{
                    padding: '4px 12px', fontSize: 12, borderRadius: 4, cursor: 'pointer',
                    border: '1px solid var(--border)',
                    background: theme === value ? 'var(--primary)' : 'var(--secondary)',
                    color: theme === value ? 'var(--primary-foreground)' : 'var(--secondary-foreground)',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Terminal */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted-foreground)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Terminal</div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
              <span style={{ fontSize: 12 }}>Match app theme</span>
              <button
                onClick={onToggleTerminalThemeFollow}
                title="Use the recommended terminal theme for the current app theme"
                style={{
                  width: 36, height: 20, borderRadius: 10, border: 'none', cursor: 'pointer',
                  background: terminalThemeFollow ? 'var(--primary)' : 'var(--muted)',
                  position: 'relative', transition: 'background 0.2s',
                }}
              >
                <span style={{
                  position: 'absolute', top: 2, left: terminalThemeFollow ? 18 : 2,
                  width: 16, height: 16, borderRadius: 8, transition: 'left 0.2s',
                  background: terminalThemeFollow ? 'var(--primary-foreground)' : 'var(--muted-foreground)',
                }} />
              </button>
            </div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', opacity: terminalThemeFollow ? 0.6 : 1 }}>
              {TERMINAL_THEMES.map(t => (
                <button
                  key={t.id}
                  onClick={() => onSelectTerminalTheme(t.id)}
                  title={terminalThemeFollow ? 'Selecting a theme turns off "Match app theme"' : undefined}
                  style={{
                    padding: '4px 12px', fontSize: 12, borderRadius: 4, cursor: 'pointer',
                    border: terminalThemeId === t.id ? '1px solid var(--primary)' : '1px solid var(--border)',
                    background: t.theme.background, color: t.theme.foreground,
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {/* Editor */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted-foreground)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Editor</div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 12 }}>Vim Keybindings</span>
              <button
                onClick={() => setVimEnabled(!vimEnabled)}
                style={{
                  width: 36, height: 20, borderRadius: 10, border: 'none', cursor: 'pointer',
                  background: vimEnabled ? 'var(--primary)' : 'var(--muted)',
                  position: 'relative', transition: 'background 0.2s',
                }}
              >
                <span style={{
                  position: 'absolute', top: 2, left: vimEnabled ? 18 : 2,
                  width: 16, height: 16, borderRadius: '50%',
                  background: vimEnabled ? 'var(--primary-foreground)' : 'var(--muted-foreground)',
                  transition: 'left 0.2s',
                }} />
              </button>
            </div>
          </div>

          {/* Interface (backed by settings.json) */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted-foreground)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Interface</div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
              <span style={{ fontSize: 12 }}>Auto-hide tabs (show on hover)</span>
              <button
                onClick={async () => {
                  const res = await window.electronAPI.setConfigKey('tabs.autoHide', !tabsAutoHide)
                  if (!res.ok && res.error) showToast('Could not save setting', res.error)
                }}
                style={{
                  width: 36, height: 20, borderRadius: 10, border: 'none', cursor: 'pointer',
                  background: tabsAutoHide ? 'var(--primary)' : 'var(--muted)',
                  position: 'relative', transition: 'background 0.2s',
                }}
              >
                <span style={{
                  position: 'absolute', top: 2, left: tabsAutoHide ? 18 : 2,
                  width: 16, height: 16, borderRadius: 8, transition: 'left 0.2s',
                  background: tabsAutoHide ? 'var(--primary-foreground)' : 'var(--muted-foreground)',
                }} />
              </button>
            </div>
          </div>

          {/* App icon (settings.json "app.icon") */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted-foreground)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.05em' }}>App icon</div>
            <div style={{ display: 'flex', gap: 12 }} role="radiogroup" aria-label="App icon">
              {([['light', 'Light', appIconLight], ['dark', 'Dark', appIconDark]] as const).map(([id, label, src]) => {
                const selected = appIcon === id
                return (
                  <button
                    key={id}
                    role="radio"
                    aria-checked={selected}
                    data-testid={`app-icon-${id}`}
                    onClick={async () => {
                      const res = await window.electronAPI.setConfigKey('app.icon', id)
                      if (!res.ok && res.error) showToast('Could not save setting', res.error)
                    }}
                    style={{
                      display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4,
                      padding: 6, borderRadius: 10, cursor: 'pointer', background: 'transparent',
                      border: selected ? '2px solid var(--primary)' : '2px solid transparent',
                      color: 'var(--foreground)',
                    }}
                  >
                    <img src={src} alt="" width={56} height={56} style={{ display: 'block' }} />
                    <span style={{ fontSize: 11 }}>{label}</span>
                  </button>
                )
              })}
            </div>
            <div style={{ fontSize: 11, color: 'var(--muted-foreground)', marginTop: 6 }}>
              Changes the Dock icon right away. Finder and Spotlight always show the light one.
            </div>
          </div>

          {/* API Keys */}
          <div>
            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--muted-foreground)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.05em' }}>API Keys</div>
            <div style={{ fontSize: 11, color: 'var(--muted-foreground)', marginBottom: 12 }}>
              Used by the Agent tab. Keys are stored locally on your machine.
            </div>
            {providers.map(p => (
              <div key={p.id} style={{ marginBottom: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                  <span style={{ fontSize: 12, fontWeight: 500 }}>{p.label}</span>
                  <span style={{ fontSize: 10, color: 'var(--muted-foreground)', fontFamily: 'monospace' }}>{p.env}</span>
                </div>
                {editing === p.id ? (
                  <div style={{ display: 'flex', gap: 4 }}>
                    <input
                      ref={inputRef}
                      type="password"
                      value={editValue}
                      onChange={e => setEditValue(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') handleSave(p.id); if (e.key === 'Escape') { setEditing(null); setEditValue('') } }}
                      placeholder={`Paste ${p.label} API key`}
                      style={{
                        flex: 1, padding: '4px 8px', fontSize: 12, borderRadius: 4,
                        border: '1px solid var(--border)', background: 'var(--input)', color: 'var(--foreground)',
                        outline: 'none', fontFamily: 'monospace',
                      }}
                    />
                    <button
                      onClick={() => handleSave(p.id)}
                      style={{ padding: '4px 10px', fontSize: 11, borderRadius: 4, border: 'none', cursor: 'pointer', background: 'var(--primary)', color: 'var(--primary-foreground)' }}
                    >
                      Save
                    </button>
                    <button
                      onClick={() => { setEditing(null); setEditValue('') }}
                      style={{ padding: '4px 8px', fontSize: 11, borderRadius: 4, border: '1px solid var(--border)', cursor: 'pointer', background: 'var(--secondary)', color: 'var(--secondary-foreground)' }}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{
                      flex: 1, fontSize: 12, fontFamily: 'monospace', color: keys[p.id] ? 'var(--foreground)' : 'var(--muted-foreground)',
                      padding: '4px 8px', borderRadius: 4, background: 'var(--muted)',
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    }}>
                      {keys[p.id] ? mask(keys[p.id]) : 'Not set'}
                      {saved === p.id && <span style={{ marginLeft: 8, color: 'var(--primary)', fontSize: 10 }}>Saved!</span>}
                    </span>
                    <button
                      onClick={() => { setEditing(p.id); setEditValue(keys[p.id] || '') }}
                      style={{ padding: '4px 10px', fontSize: 11, borderRadius: 4, border: '1px solid var(--border)', cursor: 'pointer', background: 'var(--secondary)', color: 'var(--secondary-foreground)' }}
                    >
                      {keys[p.id] ? 'Edit' : 'Set'}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>

        </div>
      </div>
    </div>
  )
}

function IndexingIndicator({ indexStatus, rootDir, totalPdfs }: { indexStatus: Map<string, IndexStatus>; rootDir: string | null; totalPdfs: number }) {
  const [expanded, setExpanded] = useState(false)

  const indexableExts = new Set(['pdf', 'epub'])
  const entries = Array.from(indexStatus.entries())
    .filter(([p]) => {
      const ext = p.split('.').pop()?.toLowerCase() || ''
      return indexableExts.has(ext)
    })
    .map(([path, status]) => ({
      path,
      name: path.split('/').pop() || path,
      rel: rootDir ? path.slice(rootDir.length + 1) : path,
      status,
    }))
    .sort((a, b) => {
      const order: Record<string, number> = { indexing: 0, indexed: 1, none: 2 }
      return (order[a.status] ?? 3) - (order[b.status] ?? 3)
    })

  const indexing = entries.filter(e => e.status === 'indexing').length
  const indexed = entries.filter(e => e.status === 'indexed').length
  const failed = entries.filter(e => e.status === 'none').length
  const total = Math.max(totalPdfs, entries.length)

  if (total === 0) return null

  const idle = indexing === 0

  return (
    <div className="shrink-0">
      {/* Expanded panel */}
      {expanded && (
        <div className="border-t bg-card max-h-[200px] overflow-y-auto">
          {entries.map(e => (
            <div key={e.path} className="flex items-center gap-2 px-3 py-1 text-[11px]">
              {e.status === 'indexing' && <span className="w-1.5 h-1.5 rounded-full bg-yellow-500 animate-pulse shrink-0" />}
              {e.status === 'indexed' && <span className="w-1.5 h-1.5 rounded-full bg-green-500 shrink-0" />}
              {e.status === 'none' && <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />}
              <span className="truncate text-muted-foreground" title={e.rel}>{e.rel}</span>
            </div>
          ))}
        </div>
      )}
      {/* Summary bar */}
      <button
        onClick={() => setExpanded(e => !e)}
        className="w-full flex items-center gap-2 px-3 py-1.5 text-[10px] text-muted-foreground hover:bg-muted/50 transition-colors border-t"
      >
        {!idle && <span className="w-1.5 h-1.5 rounded-full bg-yellow-500 animate-pulse shrink-0" />}
        {idle && failed === 0 && <span className="w-1.5 h-1.5 rounded-full bg-green-500 shrink-0" />}
        {idle && failed > 0 && <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />}
        <span className="flex-1 text-left truncate">
          {!idle
            ? `Indexing... ${indexed}/${total}`
            : failed > 0
            ? `${indexed} indexed, ${failed} failed`
            : `${indexed} file${indexed !== 1 ? 's' : ''} indexed`
          }
        </span>
        <span className={`text-[8px] transition-transform ${expanded ? 'rotate-180' : ''}`}>▲</span>
      </button>
    </div>
  )
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function StatusBar({ indexStatus, rootDir, totalPdfs, cloudPending, onDownloadCloud }: { indexStatus: Map<string, IndexStatus>; rootDir: string | null; totalPdfs: number; cloudPending: Array<{ path: string; size: number }>; onDownloadCloud: () => void }) {
  const [expanded, setExpanded] = useState(false)

  const indexableExts = new Set(['pdf', 'epub'])
  const entries = Array.from(indexStatus.entries())
    .filter(([p]) => {
      const ext = p.split('.').pop()?.toLowerCase() || ''
      return indexableExts.has(ext)
    })
    .map(([path, status]) => ({
      path,
      name: path.split('/').pop() || path,
      rel: rootDir ? path.slice(rootDir.length + 1) : path,
      status,
    }))
    .sort((a, b) => {
      const order: Record<string, number> = { indexing: 0, indexed: 1, none: 2 }
      return (order[a.status] ?? 3) - (order[b.status] ?? 3)
    })

  const indexing = entries.filter(e => e.status === 'indexing').length
  const indexed = entries.filter(e => e.status === 'indexed').length
  const failed = entries.filter(e => e.status === 'none').length
  const total = Math.max(totalPdfs, entries.length)
  // "Idle" once nothing is actively being indexed — even if some files failed
  // or were never reported. Avoids the bar lying that work is ongoing.
  const idle = indexing === 0

  return (
    <>
      {/* Expanded detail panel above status bar */}
      {expanded && total > 0 && (
        <div className="border-t bg-card max-h-[200px] overflow-y-auto">
          {entries.map(e => (
            <div key={e.path} className="flex items-center gap-2 px-3 py-1 text-[11px]">
              {e.status === 'indexing' && <span className="w-1.5 h-1.5 rounded-full bg-yellow-500 animate-pulse shrink-0" />}
              {e.status === 'indexed' && <span className="w-1.5 h-1.5 rounded-full bg-green-500 shrink-0" />}
              {e.status === 'none' && <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/30 shrink-0" />}
              <span className="truncate text-muted-foreground" title={e.rel}>{e.rel}</span>
            </div>
          ))}
        </div>
      )}
      {/* Status bar */}
      <div className="h-6 flex items-center px-3 text-[11px] text-muted-foreground shrink-0 gap-4" style={{ background: 'var(--sidebar)' }}>
        {total > 0 && (
          <button
            onClick={() => setExpanded(e => !e)}
            className="flex items-center gap-1.5 hover:text-foreground transition-colors"
          >
            {!idle && <span className="w-1.5 h-1.5 rounded-full bg-yellow-500 animate-pulse shrink-0" />}
            {idle && failed === 0 && <span className="w-1.5 h-1.5 rounded-full bg-green-500 shrink-0" />}
            {idle && failed > 0 && <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />}
            <span>
              {!idle
                ? `Indexing... ${indexed}/${total}`
                : failed > 0
                ? `${indexed} indexed, ${failed} failed`
                : `${indexed} file${indexed !== 1 ? 's' : ''} indexed`
              }
            </span>
          </button>
        )}
        {cloudPending.length > 0 && (
          <button
            onClick={onDownloadCloud}
            className="flex items-center gap-1.5 hover:text-foreground transition-colors shrink-0"
            title={`These files live in your cloud drive and aren't downloaded. Indexing them requires downloading ${formatBytes(cloudPending.reduce((s, f) => s + f.size, 0))}.`}
          >
            <span aria-hidden>☁</span>
            <span>
              {cloudPending.length} cloud file{cloudPending.length !== 1 ? 's' : ''} not indexed — Download & index ({formatBytes(cloudPending.reduce((s, f) => s + f.size, 0))})
            </span>
          </button>
        )}
        {rootDir && (
          <span className="truncate text-muted-foreground/60" title={rootDir}>
            {rootDir.replace(/^\/Users\/[^/]+/, '~')}
          </span>
        )}
        <div className="flex-1" />
      </div>
    </>
  )
}

// --- Buffer Switcher (Ctrl+Tab) ---

function BufferSwitcher({
  buffers,
  selectedIndex,
  onSelect,
  onClose,
}: {
  buffers: OpenFile[]
  selectedIndex: number
  onSelect: (file: OpenFile) => void
  onClose: () => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // Scroll selected item into view
    const el = containerRef.current?.children[selectedIndex] as HTMLElement
    if (el) el.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex])

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-start justify-center pt-[20vh]"
      onClick={onClose}
    >
      <div
        ref={containerRef}
        className="rounded-lg overflow-auto max-h-[50vh] min-w-[340px] max-w-[500px]"
        style={{
          background: 'var(--card)',
          border: '1px solid var(--border)',
          boxShadow: '0 8px 30px rgba(0,0,0,0.35)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {buffers.map((file, i) => {
          const ext = file.name.split('.').pop()?.toLowerCase() || ''
          const icon = ext === 'pdf' ? '📄' : ext === 'kmap' ? '🗺️' : ext === 'md' ? '📝' : '📁'
          return (
            <div
              key={file.path}
              className="flex items-center gap-3 px-4 py-2.5 cursor-pointer transition-colors"
              style={{
                background: i === selectedIndex ? 'var(--accent)' : 'transparent',
                color: 'var(--foreground)',
              }}
              onClick={() => onSelect(file)}
            >
              <span className="text-sm shrink-0">{icon}</span>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium truncate">{file.name}</div>
                <div className="text-[10px] truncate" style={{ color: 'var(--muted-foreground)' }}>
                  {file.path}
                </div>
              </div>
              {i === 0 && (
                <span className="text-[9px] px-1.5 py-0.5 rounded" style={{ background: 'var(--muted)', color: 'var(--muted-foreground)' }}>
                  current
                </span>
              )}
            </div>
          )
        })}
        {buffers.length === 0 && (
          <div className="px-4 py-6 text-center text-sm" style={{ color: 'var(--muted-foreground)' }}>
            No recent files
          </div>
        )}
      </div>
    </div>
  )
}

export default function App() {
  const testConfig = window.electronAPI.getTestConfig()
  // Every window but the first is told what it is: a new main window (empty,
  // or opened on a folder) or a popout — tabs + viewer attached to a main
  // window's library, with no file tree or terminal of its own.
  const [windowInit] = useState(() => window.electronAPI.getWindowInit())
  const isPopout = windowInit?.kind === 'popout'
  const initialRoot = windowInit ? (windowInit.rootDir ?? null) : testConfig.rootDir
  const [rootDir, setRootDir] = useState<string | null>(initialRoot || null)
  const [rootDirLoaded, setRootDirLoaded] = useState(!!initialRoot || !!windowInit)

  // Load last folder from SQLite DB on mount (first window only — a later
  // window would find that folder already open in the window that saved it).
  useEffect(() => {
    loadRecentFolders() // prime the cache
    if (initialRoot || windowInit) return
    window.electronAPI.getSetting(LAST_FOLDER_KEY).then(async saved => {
      if (saved && (await window.electronAPI.claimFolder(saved)).ok) setRootDir(saved)
      setRootDirLoaded(true)
    }).catch(() => {
      setRootDirLoaded(true)
    })
  }, [])

  // A main window registers the folder it shows (one main window per folder).
  useEffect(() => {
    if (rootDir && !isPopout) void window.electronAPI.claimFolder(rootDir)
  }, [rootDir, isPopout])

  // Window title — what the Window menu and Mission Control list.
  const [openFile, setOpenFile] = useState<OpenFile | null>(() => (isPopout ? (windowInit?.file as OpenFile) ?? null : null))
  useEffect(() => {
    const folder = rootDir ? rootDir.split('/').pop() : null
    document.title = isPopout
      ? [openFile?.name, folder].filter(Boolean).join(' — ') || 'Proread'
      : folder || 'Proread'
  }, [rootDir, isPopout, openFile?.name])
  const [currentPage, setCurrentPage] = useState<number>(0)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [appIcon, setAppIcon] = useState<'light' | 'dark'>('light')
  // Proread menu → Settings… (⌘,) opens the same panel as the gear button.
  useEffect(() => window.electronAPI.onOpenSettings?.(() => setSettingsOpen(true)), [])
  const [urlInputOpen, setUrlInputOpen] = useState(false)
  // When set, the added URL's .weblink lands in this folder (tree context menu)
  const [urlInputDir, setUrlInputDir] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ title: string; body: string } | null>(null)
  const [urlInputValue, setUrlInputValue] = useState('')
  const [urlIndexing, setUrlIndexing] = useState(false)
  const [indexStatus, setIndexStatus] = useState<Map<string, IndexStatus>>(new Map())
  const [totalPdfs, setTotalPdfs] = useState(0)
  // Cloud-only files the background indexer skipped (indexing = downloading,
  // which needs explicit consent)
  const [cloudPending, setCloudPending] = useState<Array<{ path: string; size: number }>>([])
  const [treeRefreshKey, setTreeRefreshKey] = useState(0)
  const [mdViewMode, setMdViewMode] = useState<'editor' | 'preview'>('editor')
  const [kmapViewMode, setKmapViewMode] = useState<'map' | 'json'>('map')
  const [allFiles, setAllFiles] = useState<string[]>([])
  const [leftCollapsed, setLeftCollapsed] = useState(isPopout)
  const [rightCollapsed, setRightCollapsed] = useState(isPopout)

  // Window (macOS green-button) fullscreen — the traffic-light clearance in
  // the sidebar header only applies outside it. Seeded from the cursor poll's
  // fullscreen truth (events alone went stale across dev reloads).
  const [windowFullscreen, setWindowFullscreen] = useState(false)
  useEffect(() => {
    window.electronAPI.getCursorInWindow().then((r) => setWindowFullscreen(r.fullscreen)).catch(() => {})
    return window.electronAPI.onFullscreenChanged(setWindowFullscreen)
  }, [])

  // Terminal fullscreen: the terminal overlays the entire window (⌘⇧J).
  // The terminal stays mounted in the right panel — only CSS changes — so the
  // PTY (and any tmux session inside it) survives toggling.
  const [terminalFullscreen, setTerminalFullscreen] = useState(false)
  const toggleTerminalFullscreen = useCallback(() => {
    setTerminalFullscreen(prev => {
      const next = !prev
      if (next) {
        setTimeout(() => terminalFocusRef.current?.(), 100)
      }
      return next
    })
  }, [])

  // Zen mode: when on, left/right panels fade out after cursor sits idle in the center panel.
  // Toggle via ⌘K Z (matches Cursor IDE).
  // Terminal theme: independent of the app theme, unless "follow" is on —
  // then each app theme picks its recommended terminal theme.
  const [terminalThemeId, setTerminalThemeId] = useState<string>(() => {
    try { return localStorage.getItem(TERMINAL_THEME_KEY) || 'claude' } catch { return 'claude' }
  })
  const [terminalThemeFollow, setTerminalThemeFollow] = useState<boolean>(() => {
    try { return localStorage.getItem(TERMINAL_THEME_FOLLOW_KEY) !== 'false' } catch { return true }
  })
  useEffect(() => {
    try {
      localStorage.setItem(TERMINAL_THEME_KEY, terminalThemeId)
      localStorage.setItem(TERMINAL_THEME_FOLLOW_KEY, String(terminalThemeFollow))
    } catch {}
  }, [terminalThemeId, terminalThemeFollow])
  const selectTerminalTheme = useCallback((id: string) => {
    setTerminalThemeId(id)
    setTerminalThemeFollow(false)
    void window.electronAPI.setConfigKey('terminal.theme', id)
    void window.electronAPI.setConfigKey('terminal.matchAppTheme', false)
  }, [])
  const toggleTerminalThemeFollow = useCallback(() => {
    setTerminalThemeFollow(prev => {
      const next = !prev
      void window.electronAPI.setConfigKey('terminal.matchAppTheme', next)
      return next
    })
  }, [])

  const [zenMode, setZenMode] = useState<boolean>(() => {
    try { return localStorage.getItem('proread-zen-mode') === 'true' } catch { return false }
  })
  useEffect(() => {
    try { localStorage.setItem('proread-zen-mode', String(zenMode)) } catch {}
  }, [zenMode])
  const [cursorInCenter, setCursorInCenter] = useState(false)
  const [panelsFaded, setPanelsFaded] = useState(false)
  useEffect(() => {
    if (!zenMode || !cursorInCenter) {
      setPanelsFaded(false)
      return
    }
    const ZEN_IDLE_MS = 2500
    let timer: ReturnType<typeof setTimeout> | null = null
    const restart = () => {
      if (timer) clearTimeout(timer)
      setPanelsFaded(false)
      timer = setTimeout(() => setPanelsFaded(true), ZEN_IDLE_MS)
    }
    const onMove = () => restart()
    window.addEventListener('mousemove', onMove)
    restart()
    return () => {
      window.removeEventListener('mousemove', onMove)
      if (timer) clearTimeout(timer)
    }
  }, [zenMode, cursorInCenter])
  const [centerCollapsed, setCenterCollapsed] = useState(false)
  const [splitView, setSplitView] = useState(false)
  const [openFile2, setOpenFile2] = useState<OpenFile | null>(null)
  const [currentPage2, setCurrentPage2] = useState<number>(0)
  const [activePanel, setActivePanel] = useState<1 | 2>(1)
  const [highlightBboxes, setHighlightBboxes] = useState<Array<{ x: number; y: number; width: number; height: number }>>([])
  const [highlightPageNumber, setHighlightPageNumber] = useState<number | undefined>(undefined)
  const [highlightRequestId, setHighlightRequestId] = useState(0)
  const [pendingCitationTarget, setPendingCitationTarget] = useState<PendingCitationTarget | null>(null)
  const [epubCitationTarget, setEpubCitationTarget] = useState<EpubCitationTarget | undefined>(undefined)

  // Obsidian-style tabs, one list per split panel. openFile/openFile2 remain
  // the single source of truth for what's showing — a tab list just remembers
  // the other buffers, and sync effects below mirror the active file into the
  // active tab slot. Opening a file therefore replaces the active tab unless
  // a new tab was appended first (⌘-click in the tree, palette, + button).
  const [tabs1, setTabs1] = useState<Tab[]>([emptyTab()])
  const [activeTab1, setActiveTab1] = useState(0)
  const [tabs2, setTabs2] = useState<Tab[]>([emptyTab()])
  const [activeTab2, setActiveTab2] = useState(0)

  // User config from settings.json (main process watches the file; hand-edits
  // apply live). On a broken file, defaults apply and the error is surfaced.
  //
  // The file is the source of truth for the preferences it names; preferences
  // it doesn't name yet keep their localStorage value and are migrated INTO
  // the file once, so settings.json always lists everything configurable.
  const [configError, setConfigError] = useState<string | null>(null)
  const [tabsAutoHide, setTabsAutoHide] = useState(false)
  const [treeSortBy, setTreeSortBy] = useState<'name' | 'modified' | 'kind'>('name')
  useEffect(() => {
    let migrated = false
    const apply = (data: { config: Record<string, unknown>; raw: Record<string, unknown>; error: string | null }) => {
      const c = data.config
      const raw = data.raw || {}
      setConfigError(data.error)
      setTabsAutoHide(!!c['tabs.autoHide'])
      setAppIcon(c['app.icon'] === 'dark' ? 'dark' : 'light')
      if (['name', 'modified', 'kind'].includes(c['tree.sortBy'] as string)) setTreeSortBy(c['tree.sortBy'] as 'name' | 'modified' | 'kind')
      if ('theme' in raw && ['light', 'dark', 'solarized-light', 'soft-dark', 'soft-light', 'ghostty'].includes(c['theme'] as string)) {
        setThemeState(c['theme'] as Theme)
      }
      if ('editor.vimKeybindings' in raw) setVimEnabledState(!!c['editor.vimKeybindings'])
      if ('terminal.theme' in raw) setTerminalThemeId(String(c['terminal.theme']))
      if ('terminal.matchAppTheme' in raw) setTerminalThemeFollow(!!c['terminal.matchAppTheme'])
      if (!data.error && !migrated) {
        migrated = true
        // Closure holds first-render values, i.e. exactly the pre-file
        // (localStorage-derived) preferences worth migrating.
        const seeds: Array<[string, unknown]> = [
          ['theme', theme],
          ['editor.vimKeybindings', vimEnabled],
          ['terminal.theme', terminalThemeId],
          ['terminal.matchAppTheme', terminalThemeFollow],
          ['tabs.autoHide', false],
        ]
        for (const [k, v] of seeds) {
          if (!(k in raw)) void window.electronAPI.setConfigKey(k, v)
        }
      }
    }
    window.electronAPI.getConfig().then(apply)
    return window.electronAPI.onConfigChanged(apply)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Left sidebar: file tree or the persistent search panel
  const [sidebarView, setSidebarView] = useState<'files' | 'search'>('files')
  const [sidebarSearchQuery, setSidebarSearchQuery] = useState('')
  const [sidebarSearchFocusKey, setSidebarSearchFocusKey] = useState(0)
  const openSidebarSearch = useCallback((prefill?: string) => {
    setLeftCollapsed(false)
    setSidebarView('search')
    if (prefill !== undefined) setSidebarSearchQuery(prefill)
    setSidebarSearchFocusKey(k => k + 1)
  }, [])

  // ⌘⇧F toggles like VS Code: open+focus the search view, and when it is
  // already showing, hide the sidebar again.
  const toggleSidebarSearch = useCallback(() => {
    if (!leftCollapsed && sidebarView === 'search') setLeftCollapsed(true)
    else openSidebarSearch()
  }, [leftCollapsed, sidebarView, openSidebarSearch])

  // In-document find bar (⌘F) over panel 1's viewer content
  const [findOpen, setFindOpen] = useState(false)
  useEffect(() => { setFindOpen(false) }, [openFile?.path])

  // MRU buffer list (most recently used first)
  const [mruBuffers, setMruBuffers] = useState<OpenFile[]>([])
  const [bufferSwitcherOpen, setBufferSwitcherOpen] = useState(false)
  const [bufferSwitcherIndex, setBufferSwitcherIndex] = useState(0)

  // Mirror the active file into the active tab slot (see tab state above).
  useEffect(() => {
    setTabs1(prev => (prev[activeTab1]?.file === openFile ? prev : prev.map((t, i) => (i === activeTab1 ? { ...t, file: openFile } : t))))
  }, [openFile, activeTab1])
  useEffect(() => {
    setTabs2(prev => (prev[activeTab2]?.file === openFile2 ? prev : prev.map((t, i) => (i === activeTab2 ? { ...t, file: openFile2 } : t))))
  }, [openFile2, activeTab2])

  const selectTab = useCallback((panel: 1 | 2, i: number) => {
    if (panel === 2) { setActiveTab2(i); setOpenFile2(tabs2[i]?.file ?? null) }
    else { setActiveTab1(i); setOpenFile(tabs1[i]?.file ?? null) }
  }, [tabs1, tabs2])

  /** ⌘⇧[ / ⌘⇧]: cycle through the active panel's tabs, wrapping. */
  const cycleTab = useCallback((dir: -1 | 1) => {
    const panel: 1 | 2 = splitView && activePanel === 2 ? 2 : 1
    const tabs = panel === 2 ? tabs2 : tabs1
    const active = panel === 2 ? activeTab2 : activeTab1
    if (tabs.length < 2) return
    selectTab(panel, (active + dir + tabs.length) % tabs.length)
  }, [splitView, activePanel, tabs1, tabs2, activeTab1, activeTab2, selectTab])

  /** ⌘1–⌘8: the active panel's Nth tab; ⌘9: its last tab (as in Chrome). */
  const jumpToTab = useCallback((n: number) => {
    const panel: 1 | 2 = splitView && activePanel === 2 ? 2 : 1
    const tabs = panel === 2 ? tabs2 : tabs1
    if (!tabs.length) return
    const i = n === 9 ? tabs.length - 1 : n - 1
    if (i < tabs.length) selectTab(panel, i)
  }, [splitView, activePanel, tabs1, tabs2, selectTab])

  // Opening a file marks it as recently read (the empty tab's "Continue reading").
  useEffect(() => { if (openFile?.path && openFile.type !== 'terminal') touchPosition(openFile.path) }, [openFile?.path, openFile?.type])
  useEffect(() => { if (openFile2?.path && openFile2.type !== 'terminal') touchPosition(openFile2.path) }, [openFile2?.path, openFile2?.type])

  const toggleSplitView = useCallback(() => {
    setSplitView(prev => {
      const next = !prev
      if (next) {
        // Entering split: seed second panel with current file, focus it
        setOpenFile2(openFile)
        setActivePanel(2)
      } else {
        setOpenFile2(null)
        setActivePanel(1)
      }
      return next
    })
  }, [openFile])

  // View → Zoom In / Zoom Out / Actual Size (⌘+ / ⌘− / ⌘0) zoom what has
  // focus: see lib/zoom.ts. The reading-pane zoom and the terminal font size
  // are kept per app (both panels, all terminals), like a reading preference.
  const [readingZoom, setReadingZoom] = useState<number>(() => {
    try { const v = Number(localStorage.getItem('proread-reading-zoom')); return v >= 0.5 && v <= 3 ? v : 1 } catch { return 1 }
  })
  const [terminalFontSize, setTerminalFontSize] = useState<number>(() => {
    try { const v = Number(localStorage.getItem('proread-terminal-font-size')); return v >= 8 && v <= 32 ? v : TERMINAL_FONT_DEFAULT } catch { return TERMINAL_FONT_DEFAULT }
  })
  useEffect(() => { try { localStorage.setItem('proread-reading-zoom', String(readingZoom)) } catch {} }, [readingZoom])
  const [textWidth, setTextWidth] = useState<TextWidth>(() => {
    try { const v = localStorage.getItem('proread-text-width'); return isTextWidth(v) ? v : 'medium' } catch { return 'medium' }
  })
  useEffect(() => { try { localStorage.setItem('proread-text-width', textWidth) } catch {} }, [textWidth])
  useEffect(() => { try { localStorage.setItem('proread-terminal-font-size', String(terminalFontSize)) } catch {} }, [terminalFontSize])

  const zoomFocused = useCallback((dir: ZoomDir) => {
    const el = document.activeElement as HTMLElement | null
    if (el?.closest('.xterm')) {
      setTerminalFontSize(f => stepTerminalFont(f, dir))
      return
    }
    // In a reading pane: that pane. Anywhere else (file tree, nothing
    // focused): the active pane, which is what the reader is looking at.
    const own = el?.closest<HTMLElement>('[data-reading-panel]')?.dataset.readingPanel
    const panel = own ?? (splitView && activePanel === 2 ? '2' : '1')
    if (zoomViewerIn(document.querySelector(`[data-reading-panel="${panel}"]`), dir)) return
    setReadingZoom(z => stepReadingZoom(z, dir))
  }, [splitView, activePanel])

  useEffect(() => window.electronAPI.onMenuCommand((command) => {
    const width = command.startsWith('text-width:') ? command.slice('text-width:'.length) : null
    if (isTextWidth(width)) return setTextWidth(width)
    switch (command) {
      case 'zoom-in': return zoomFocused(1)
      case 'zoom-out': return zoomFocused(-1)
      case 'zoom-reset': return zoomFocused(0)
    }
    if (isPopout) return // no sidebar, terminal or second panel in a popout
    switch (command) {
      case 'toggle-sidebar': return setLeftCollapsed(prev => !prev)
      case 'toggle-terminal': return setRightCollapsed(prev => !prev)
      case 'split-view': return toggleSplitView()
      case 'terminal-fullscreen': return toggleTerminalFullscreen()
      case 'zen': return setZenMode(prev => !prev)
    }
  }), [zoomFocused, toggleSplitView, toggleTerminalFullscreen, isPopout])

  /** Append an empty tab to a panel (defaults to the active one) and focus it. */
  const newTab = useCallback((panel?: 1 | 2) => {
    const p = panel ?? (splitView && activePanel === 2 ? 2 : 1)
    if (p === 2) { setActiveTab2(tabs2.length); setTabs2(t => [...t, emptyTab()]); setOpenFile2(null) }
    else { setActiveTab1(tabs1.length); setTabs1(t => [...t, emptyTab()]); setOpenFile(null) }
    return p
  }, [splitView, activePanel, tabs1.length, tabs2.length])

  const closeTab = useCallback((panel: 1 | 2, i: number) => {
    const tabs = panel === 2 ? tabs2 : tabs1
    const active = panel === 2 ? activeTab2 : activeTab1
    const setTabs = panel === 2 ? setTabs2 : setTabs1
    const setActive = panel === 2 ? setActiveTab2 : setActiveTab1
    const setFile = panel === 2 ? setOpenFile2 : setOpenFile
    const closing = tabs[i]
    if (closing?.file?.type === 'terminal' && closing.file.ptyId != null) {
      window.electronAPI.ptyTabKill(closing.file.ptyId)
    }
    const next = tabs.filter((_, j) => j !== i)
    if (next.length === 0) { setTabs([emptyTab()]); setActive(0); setFile(null); return }
    let a = active
    if (i < a) a -= 1
    else if (i === a) a = Math.min(i, next.length - 1)
    setTabs(next)
    setActive(a)
    if (i === active) setFile(next[a]?.file ?? null)
  }, [tabs1, tabs2, activeTab1, activeTab2])

  // Move a tab into a popout window (Obsidian's "Move to new window").
  // Terminal tabs stay: their shell is bound to this window.
  const popOutTab = useCallback(async (panel: 1 | 2, i: number) => {
    const f = (panel === 2 ? tabs2 : tabs1)[i]?.file
    if (!f) return
    if (f.type === 'terminal') {
      showToast("Terminal tabs can't move to a new window", 'Their shell belongs to this window.', 4000)
      return
    }
    // The reading position comes along through the shared position memory.
    const { path, name, type, weblinkData } = f
    const r = await window.electronAPI.popoutFile({ path, name, type, weblinkData })
    if (r.ok) closeTab(panel, i)
    else if (r.error) showToast('Could not open a new window', r.error, 4000)
  }, [tabs1, tabs2, closeTab])
  const popOutActiveTab = useCallback(() => {
    const panel: 1 | 2 = splitView && activePanel === 2 ? 2 : 1
    void popOutTab(panel, panel === 2 ? activeTab2 : activeTab1)
  }, [splitView, activePanel, activeTab1, activeTab2, popOutTab])

  const terminalCloseTabRef = useRef<(() => void) | undefined>(undefined)
  // Where the terminal panel renders its tab strip (the panel's header row).
  const [terminalStripEl, setTerminalStripEl] = useState<HTMLDivElement | null>(null)

  // ⌘W (claimed from the menu accelerator in main): close the active tab;
  // when the only tab left is already empty, close the window instead.
  useEffect(() => {
    return window.electronAPI.onShortcutCloseTab(() => {
      // With the terminal panel focused, ⌘W closes the terminal tab.
      if ((document.activeElement as HTMLElement | null)?.closest('[data-terminal-panel]')) {
        terminalCloseTabRef.current?.()
        return
      }
      const panel: 1 | 2 = splitView && activePanel === 2 ? 2 : 1
      const tabs = panel === 2 ? tabs2 : tabs1
      const active = panel === 2 ? activeTab2 : activeTab1
      if (tabs.length === 1 && !tabs[0]?.file) {
        // Nothing left in this panel. Whole-window close only outside split
        // view — in a split, ⌘W on an emptied panel just stays put.
        if (!splitView) window.close()
        return
      }
      closeTab(panel, active)
    })
  }, [splitView, activePanel, tabs1, tabs2, activeTab1, activeTab2, closeTab])

  const resetTabs = useCallback(() => {
    for (const t of [...tabs1, ...tabs2]) {
      if (t.file?.type === 'terminal' && t.file.ptyId != null) window.electronAPI.ptyTabKill(t.file.ptyId)
    }
    setTabs1([emptyTab()]); setActiveTab1(0)
    setTabs2([emptyTab()]); setActiveTab2(0)
  }, [tabs1, tabs2])

  // "Restore Tabs" (⌘⇧T / palette): rebuild the last saved layout for this
  // library. Replaces current tabs — it's an explicit command, not a merge.
  const restoreTabs = useCallback(async () => {
    if (!rootDir) return
    let session: SavedSession | null = null
    try { session = JSON.parse(localStorage.getItem(sessionKey(rootDir)) || 'null') } catch {}
    if (!session || !Array.isArray(session.tabs1)) {
      showToast('No saved tabs', 'Nothing was saved for this folder yet.', 5000)
      return
    }
    const revive = async (saved: SavedTab[]): Promise<Tab[]> => {
      const out: Tab[] = []
      for (const s of saved) {
        if (s.kind === 'terminal') {
          const { id } = await window.electronAPI.ptyTabCreate({ cwd: rootDir })
          if (id >= 0) out.push({ file: { path: `terminal://${id}`, name: `Terminal ${id}`, type: 'terminal', ptyId: id }, back: [], forward: [] })
          else out.push(emptyTab())
        } else if (s.kind === 'file') {
          const type = getFileType(s.name)
          if (!type) { out.push(emptyTab()); continue }
          if (type === 'weblink') {
            try {
              const data = JSON.parse(await window.electronAPI.readTextFile(s.path))
              out.push({ file: { path: s.path, name: data.title || s.name, type: data.type === 'youtube' ? 'youtube' : 'web-article', weblinkData: data }, back: [], forward: [] })
            } catch { out.push(emptyTab()) } // weblink deleted since; keep the slot
          } else {
            out.push({ file: { path: s.path, name: s.name, type }, back: [], forward: [] })
          }
        } else {
          out.push(emptyTab())
        }
      }
      return out.length ? out : [emptyTab()]
    }
    // Fresh shells replace old terminals; kill the current tabs' PTYs first.
    for (const t of [...tabs1, ...tabs2]) {
      if (t.file?.type === 'terminal' && t.file.ptyId != null) window.electronAPI.ptyTabKill(t.file.ptyId)
    }
    const t1 = await revive(session.tabs1)
    const a1 = Math.min(Math.max(0, session.active1 || 0), t1.length - 1)
    setTabs1(t1); setActiveTab1(a1); setOpenFile(t1[a1]?.file ?? null)
    if (session.split) {
      const t2 = await revive(session.tabs2)
      const a2 = Math.min(Math.max(0, session.active2 || 0), t2.length - 1)
      setSplitView(true); setTabs2(t2); setActiveTab2(a2); setOpenFile2(t2[a2]?.file ?? null)
    }
    setCenterCollapsed(false)
  }, [rootDir, tabs1, tabs2])

  // --- Per-tab navigation history (Chrome semantics: jumps push, scrolling
  // and tab switches don't; back/forward restore file + position). ---
  const currentLoc = useCallback((panel: 1 | 2): HistoryLoc | null => {
    const f = panel === 2 ? openFile2 : openFile
    if (!f) return null
    const pos = loadPosition(f.path)
    return { file: f, page: pos?.page, scrollTop: pos?.scrollTop, locator: pos?.locator }
  }, [openFile, openFile2])

  const pushHistory = useCallback((panel: 1 | 2, loc: HistoryLoc | null) => {
    if (!loc) return
    const setTabs = panel === 2 ? setTabs2 : setTabs1
    const active = panel === 2 ? activeTab2 : activeTab1
    setTabs(prev => prev.map((t, i) => (i === active ? { ...t, back: [...t.back, loc].slice(-50), forward: [] } : t)))
  }, [activeTab1, activeTab2])

  const historyGo = useCallback((panel: 1 | 2, dir: -1 | 1) => {
    const tabs = panel === 2 ? tabs2 : tabs1
    const active = panel === 2 ? activeTab2 : activeTab1
    const tab = tabs[active]
    if (!tab) return
    const stack = dir === -1 ? tab.back : tab.forward
    if (!stack.length) return
    const loc = stack[stack.length - 1]
    const cur = currentLoc(panel)
    const setTabs = panel === 2 ? setTabs2 : setTabs1
    setTabs(prev => prev.map((t, i) => {
      if (i !== active) return t
      return dir === -1
        ? { ...t, back: t.back.slice(0, -1), forward: cur ? [...t.forward, cur] : t.forward }
        : { ...t, back: cur ? [...t.back, cur] : t.back, forward: t.forward.slice(0, -1) }
    }))
    // Restore: seed scroll-memory with the recorded position, then reopen with
    // a nonce so a same-file PDF remounts at the target page.
    if (loc.page !== undefined || loc.scrollTop !== undefined || loc.locator !== undefined) {
      savePosition(loc.file.path, { page: loc.page, scrollTop: loc.scrollTop, locator: loc.locator })
    }
    const restored: OpenFile = { ...loc.file, initialPage: loc.page, navSeq: Date.now() }
    ;(panel === 2 ? setOpenFile2 : setOpenFile)(restored)
    setCenterCollapsed(false)
  }, [tabs1, tabs2, activeTab1, activeTab2, currentLoc])

  /** A shell in a reading-pane tab — nvim on your notes, git, anything. */
  const openTerminalTab = useCallback(async () => {
    const { id, error } = await window.electronAPI.ptyTabCreate({ cwd: rootDir || undefined })
    if (id < 0) { showToast('Could not start terminal', error || 'unknown error'); return }
    const f: OpenFile = { path: `terminal://${id}`, name: `Terminal ${id}`, type: 'terminal', ptyId: id }
    const p = newTab()
    if (p === 2) setOpenFile2(f)
    else setOpenFile(f)
  }, [rootDir, newTab])

  // Theme state. localStorage seeds the very first paint; settings.json is
  // the durable store (the UI setter persists there, the config watcher
  // applies hand-edits).
  const [theme, setThemeState] = useState<Theme>(() => {
    const saved = localStorage.getItem(THEME_STORAGE_KEY)
    if (
      saved === 'light' || saved === 'dark' || saved === 'solarized-light' ||
      saved === 'soft-dark' || saved === 'soft-light' || saved === 'ghostty'
    ) return saved
    return 'soft-light'
  })
  const setTheme = useCallback((t: Theme) => {
    setThemeState(t)
    void window.electronAPI.setConfigKey('theme', t)
  }, [])

  // Resolved terminal theme (follow → recommended per app theme)
  const effectiveTerminalThemeId = terminalThemeFollow
    ? (RECOMMENDED_TERMINAL_THEME[theme] ?? 'claude')
    : terminalThemeId
  const effectiveTerminalTheme = getTerminalTheme(effectiveTerminalThemeId)

  // Vim mode state (global setting; persisted to settings.json)
  const [vimEnabled, setVimEnabledState] = useState(() => {
    const saved = localStorage.getItem(VIM_MODE_KEY)
    return saved === null ? true : saved === 'true'
  })
  const setVimEnabled = useCallback((v: boolean) => {
    setVimEnabledState(v)
    void window.electronAPI.setConfigKey('editor.vimKeybindings', v)
  }, [])

  useEffect(() => {
    localStorage.setItem(VIM_MODE_KEY, String(vimEnabled))
  }, [vimEnabled])

  // Command palette state
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [paletteMode, setPaletteMode] = useState<PaletteMode>('root')

  const openPalette = useCallback((mode: PaletteMode = 'root') => {
    setPaletteMode(mode)
    setPaletteOpen(true)
  }, [])

  const closePalette = useCallback(() => {
    setPaletteOpen(false)
    setPaletteMode('root')
  }, [])

  // Apply theme on mount and change
  useEffect(() => {
    applyTheme(theme)
    localStorage.setItem(THEME_STORAGE_KEY, theme)
  }, [theme])

  // Save folder to recents on mount + trigger background indexing
  useEffect(() => {
    if (rootDir && !isPopout) {
      addRecentFolder(rootDir)
      // Fresh folder, fresh counts — otherwise the status bar keeps totting
      // up files from the previously opened library.
      setIndexStatus(new Map())
      setTotalPdfs(0)
      setCloudPending([])
      window.electronAPI.indexBgAll(rootDir).then(r => {
        if (r.totalFiles) setTotalPdfs(r.totalFiles)
        else if (r.totalPdfs) setTotalPdfs(r.totalPdfs)
        setCloudPending(r.cloudSkipped ?? [])
      })
    }
  }, [rootDir])

  // Load all files for Cmd+P search
  useEffect(() => {
    if (rootDir) {
      window.electronAPI.listAllFiles(rootDir).then(setAllFiles)
    } else {
      setAllFiles([])
    }
  }, [rootDir, treeRefreshKey])

  // File watching — auto-refresh tree when files change on disk
  useEffect(() => {
    if (!rootDir) return
    window.electronAPI.watchDir(rootDir)
    const removeListener = window.electronAPI.onFsChanged(() => {
      setTreeRefreshKey(k => k + 1)
    })
    return () => {
      window.electronAPI.unwatchDir()
      removeListener()
    }
  }, [rootDir])


  // Navigate back in buffer history
  // Buffer switcher: select and close
  const selectBuffer = useCallback((file: OpenFile) => {
    setBufferSwitcherOpen(false)
    if (openFile && openFile.path !== file.path) pushHistory(1, currentLoc(1))
    setOpenFile(file)
    setCenterCollapsed(false)
    setHighlightBboxes([])
    setHighlightPageNumber(undefined)
    setMruBuffers(prev => {
      const filtered = prev.filter(f => f.path !== file.path)
      return [file, ...filtered]
    })
  }, [openFile, pushHistory, currentLoc])

  // Mouse buttons 4/5 (browser back/forward)
  useEffect(() => {
    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return
      e.preventDefault()
      historyGo(splitView && activePanel === 2 ? 2 : 1, e.button === 3 ? -1 : 1)
    }
    window.addEventListener('mouseup', onMouseUp)
    return () => window.removeEventListener('mouseup', onMouseUp)
  }, [historyGo, splitView, activePanel])

  // Keyboard shortcuts
  useEffect(() => {
    let cmdKAwaiting = false
    let cmdKTimer: ReturnType<typeof setTimeout> | null = null
    const clearCmdK = () => {
      cmdKAwaiting = false
      if (cmdKTimer) { clearTimeout(cmdKTimer); cmdKTimer = null }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      // Exactly one of ⌘/Ctrl. Both together is never one of our bindings —
      // notably ⌃⌘F is macOS toggle-fullscreen, which a greedy check stole.
      const mod = (e.metaKey || e.ctrlKey) && !(e.metaKey && e.ctrlKey)

      // ⌘K Z chord — toggle zen mode (matches Cursor IDE)
      if (cmdKAwaiting) {
        if (e.key.toLowerCase() === 'z') {
          e.preventDefault()
          setZenMode(prev => !prev)
          clearCmdK()
          return
        }
        // ⌘K O — move the active tab to a new window (VS Code's binding)
        if (e.key.toLowerCase() === 'o') {
          e.preventDefault()
          popOutActiveTab()
          clearCmdK()
          return
        }
        clearCmdK()
        // fall through to normal handling
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        cmdKAwaiting = true
        if (cmdKTimer) clearTimeout(cmdKTimer)
        cmdKTimer = setTimeout(() => { cmdKAwaiting = false; cmdKTimer = null }, 1500)
        return
      }

      // Ctrl+Tab / Ctrl+Shift+Tab — cycle right/left through the active
      // panel's tabs (replaced the MRU buffer switcher on these keys).
      if (e.ctrlKey && e.key === 'Tab') {
        e.preventDefault()
        cycleTab(e.shiftKey ? -1 : 1)
        return
      }

      // ⌘1–9 — jump to a reading tab. With the terminal panel focused its
      // own handler takes these keys (terminal tabs) and they never get here.
      // (Keys forwarded from the EPUB frame carry no code, only the key.)
      const digit = /^Digit[1-9]$/.test(e.code) ? Number(e.code.slice(5)) : /^[1-9]$/.test(e.key) ? Number(e.key) : 0
      if (mod && !e.shiftKey && !e.altKey && digit) {
        e.preventDefault()
        jumpToTab(digit)
        return
      }

      if (mod && e.shiftKey && e.key === 'p') {
        e.preventDefault()
        if (paletteOpen) closePalette()
        else openPalette('root')
      } else if (mod && !e.shiftKey && e.key === 'p') {
        e.preventDefault()
        if (paletteOpen) closePalette()
        else openPalette('file')
      } else if (isPopout && mod && ['b', 'l', 'j'].includes(e.key.toLowerCase())) {
        // A popout has no file tree or terminal to toggle.
        e.preventDefault()
      } else if (isPopout && mod && e.shiftKey && e.key.toLowerCase() === 't') {
        e.preventDefault()
      } else if (mod && !e.shiftKey && e.key === 'b') {
        e.preventDefault()
        setLeftCollapsed(prev => !prev)
      } else if (mod && !e.shiftKey && e.key === 'l') {
        e.preventDefault()
        setRightCollapsed(prev => !prev)
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        toggleSidebarSearch()
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'f') {
        // ⌘F: in-document find. CodeMirror and xterm own their focused ⌘F.
        const el = document.activeElement as HTMLElement | null
        if (el?.closest('.cm-editor') || el?.closest('.xterm')) return
        e.preventDefault()
        const f = splitView && activePanel === 2 ? openFile2 : openFile
        if (!f) return
        if (f.type === 'pdf') {
          // Virtualized pages make DOM find unreliable; a doc-scoped library
          // search deep-links to the exact block instead.
          openSidebarSearch(`path:${f.name} `)
        } else {
          setFindOpen(true)
        }
      } else if (mod && !e.shiftKey && e.key === '[') {
        e.preventDefault()
        historyGo(splitView && activePanel === 2 ? 2 : 1, -1)
      } else if (mod && !e.shiftKey && e.key === ']') {
        e.preventDefault()
        historyGo(splitView && activePanel === 2 ? 2 : 1, 1)
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'j') {
        e.preventDefault()
        toggleTerminalFullscreen()
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 't') {
        e.preventDefault()
        restoreTabs()
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 't') {
        e.preventDefault()
        newTab()
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'j') {
        e.preventDefault()
        const terminalFocused = !!(document.activeElement as HTMLElement | null)?.closest('.xterm')
        if (terminalFocused) {
          // Land where typing/scrolling actually happens: the editor's text
          // (so the cursor shows in a markdown note), else the scrolling
          // reader view, else the pane itself.
          const root = mainAreaRef.current
          const target =
            root?.querySelector<HTMLElement>('.cm-content') ??
            root?.querySelector<HTMLElement>('.overflow-auto[tabindex="0"]') ??
            root
          target?.focus()
        } else {
          setRightCollapsed(false)
          terminalFocusRef.current?.()
        }
      }
    }

    // Ctrl key release confirms buffer switcher selection
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Control' && bufferSwitcherOpen) {
        const file = mruBuffers[bufferSwitcherIndex]
        if (file) selectBuffer(file)
        else setBufferSwitcherOpen(false)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
    }
  }, [paletteOpen, openPalette, closePalette, bufferSwitcherOpen, bufferSwitcherIndex, mruBuffers, selectBuffer, toggleTerminalFullscreen, newTab, openSidebarSearch, toggleSidebarSearch, splitView, activePanel, openFile, openFile2, historyGo, restoreTabs, cycleTab, jumpToTab, popOutActiveTab, isPopout])

  // Panel widths
  const [leftWidth, setLeftWidth] = useState(240)
  const [rightWidth, setRightWidth] = useState(480)

  // Refs
  const terminalWriteRef = useRef<(text: string, opts?: { paste?: boolean }) => void>(undefined)
  const terminalFocusRef = useRef<() => void>(undefined)
  const mainAreaRef = useRef<HTMLDivElement>(null)

  // A popout has no terminal: everything that would type into one (Ask,
  // reading-mode snips, ⌘⇧1) goes to its main window's terminal instead.
  useEffect(() => {
    if (!isPopout) return
    terminalWriteRef.current = (text) => { void window.electronAPI.parentTerminalWrite(text) }
    terminalFocusRef.current = () => {}
  }, [isPopout])
  useEffect(() => {
    if (isPopout) return
    return window.electronAPI.onTerminalRemoteWrite(({ text }) => {
      setRightCollapsed(false)
      terminalWriteRef.current?.(text)
      terminalFocusRef.current?.()
    })
  }, [isPopout])

  // Shortcuts from Electron main process (works even when iframe has focus)
  useEffect(() => {
    const buildContextAndSend = async (action: 'ask' | 'explain') => {
      const text = window.electronAPI.readClipboard()
      const trimmed = text?.trim()
      if (!trimmed || trimmed.length < 3) return

      const fileName = openFile?.name || 'the document'
      let page = currentPage
      if (openFile?.type === 'pdf' && page === 0) {
        try {
          page = await window.electronAPI.getPdfCurrentPage()
        } catch {}
      }
      const pagePart = page > 0 ? `, page ${page}` : ''
      const context = `"${fileName}"${pagePart}`

      const askPrefix = `I'm reading ${context}. Here's a selected passage:\n\n"${trimmed}"\n\n`
      const explainPrompt = `I'm reading ${context}. Briefly explain this passage:\n\n"${trimmed}"`

      // Make sure the right panel is open so the active tab's input/terminal is mounted.
      setRightCollapsed(false)

      {
        // Write into the running terminal (e.g. Claude Code CLI). For "ask", omit trailing
        // newline so the user can keep typing; for "explain", press Enter to submit.
        const flat = (action === 'ask' ? askPrefix : explainPrompt).replace(/\n/g, ' ').trim()
        setTimeout(() => {
          terminalFocusRef.current?.()
          if (action === 'ask') {
            terminalWriteRef.current?.(flat + ' ')
            setTimeout(() => terminalFocusRef.current?.(), 50)
          } else {
            terminalWriteRef.current?.(flat, { paste: true })
            setTimeout(() => {
              terminalWriteRef.current?.('\r')
              terminalFocusRef.current?.()
            }, 250)
          }
        }, 80)
        return
      }
    }

    const removeAsk = window.electronAPI.onShortcutAsk(() => {
      buildContextAndSend('ask')
    })

    const removeSummarize = window.electronAPI.onShortcutSummarize(() => {
      buildContextAndSend('explain')
    })

    return () => {
      removeAsk()
      removeSummarize()
    }
  }, [openFile, currentPage])

  // App-wide toasts (lib/toast.ts): the non-blocking replacement for
  // window.alert — errors auto-dismiss, sticky notices wait for "Got it".
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = onToast(({ title, body, timeout }) => {
      setNotice({ title, body: body || '' })
      clearTimeout(timer)
      if (timeout) timer = setTimeout(() => setNotice(null), timeout)
    })
    return () => { off(); clearTimeout(timer) }
  }, [])

  // One-time notice when we first write agent instruction files into a folder
  useEffect(() => {
    return window.electronAPI.onAgentFilesNotice(({ files }) =>
      setNotice({
        title: `Added ${files}`,
        body: 'So your terminal agent knows how to read this library. Anything you write outside the marked block is preserved; for durable customization use .claude/skills/.',
      })
    )
  }, [])

  // Index status listeners. Filtered to the open folder: the previous
  // folder's background queue keeps finishing in the main process after a
  // switch, and its events must not leak into this folder's counts.
  useEffect(() => {
    const inRoot = (p: string) => !!rootDir && p.startsWith(rootDir + '/')
    const removeProgress = window.electronAPI.onIndexProgress(({ filePath }) => {
      if (!inRoot(filePath)) return
      setIndexStatus(prev => {
        if (prev.get(filePath) === 'indexed') return prev
        return new Map(prev).set(filePath, 'indexing')
      })
    })
    const removeComplete = window.electronAPI.onIndexComplete(({ filePath }) => {
      if (!inRoot(filePath)) return
      setIndexStatus(prev => new Map(prev).set(filePath, 'indexed'))
      setCloudPending(prev => prev.some(f => f.path === filePath) ? prev.filter(f => f.path !== filePath) : prev)
      setTreeRefreshKey(k => k + 1)
    })
    const removeError = window.electronAPI.onIndexError(({ filePath }) => {
      if (!inRoot(filePath)) return
      setIndexStatus(prev => new Map(prev).set(filePath, 'none'))
      setCloudPending(prev => prev.some(f => f.path === filePath) ? prev.filter(f => f.path !== filePath) : prev)
    })
    return () => { removeProgress(); removeComplete(); removeError() }
  }, [rootDir])

  // Auto-index PDF/EPUB on open. EPUBs used to be covered by the background
  // pass alone, but cloud-only files are skipped there — opening one is the
  // explicit consent to download + index it.
  useEffect(() => {
    if (!openFile || (openFile.type !== 'pdf' && openFile.type !== 'epub') || !rootDir) return
    const filePath = openFile.path
    // Skip if already indexed or indexing
    if (indexStatus.get(filePath) === 'indexed' || indexStatus.get(filePath) === 'indexing') return
    setIndexStatus(prev => new Map(prev).set(filePath, 'indexing'))
    window.electronAPI.indexPdf(rootDir, filePath)
  }, [openFile, rootDir])

  // One main window per folder: a folder already open elsewhere focuses that
  // window instead. An empty window that asked for it has nothing left to
  // show, so it closes (Obsidian's behavior for an already-open vault).
  const claimFolderHere = useCallback(async (path: string): Promise<boolean> => {
    if (path === rootDir) return true
    const r = await window.electronAPI.claimFolder(path)
    if (r.ok) return true
    if (!rootDir) window.close()
    else showToast('Already open', `${path.split('/').pop()} is open in another window.`, 4000)
    return false
  }, [rootDir])

  const handleOpenFolder = useCallback(async () => {
    const path = await window.electronAPI.openFolder()
    if (path && await claimFolderHere(path)) {
      setRootDir(path)
      setOpenFile(null)
      setOpenFile2(null)
      resetTabs()
      addRecentFolder(path)
    }
  }, [resetTabs, claimFolderHere])

  const openFolderInNewWindow = useCallback(async () => {
    const path = await window.electronAPI.openFolder()
    if (path) void window.electronAPI.newWindow(path)
  }, [])

  const switchToFolder = useCallback(async (path: string) => {
    if (!(await claimFolderHere(path))) return
    setRootDir(path)
    setOpenFile(null)
    setOpenFile2(null)
    resetTabs()
    addRecentFolder(path)
  }, [resetTabs, claimFolderHere])

  // After opening a file, hand keyboard focus to the document so arrow keys
  // scroll the reading pane rather than whatever was focused (the file tree).
  // Viewers mount their focusable scroll container only once content loads
  // (a PDF takes hundreds of ms), so poll briefly until it exists.
  const focusReaderGeneration = useRef(0)
  const focusReader = useCallback(() => {
    const generation = ++focusReaderGeneration.current
    const startActive = document.activeElement
    const tryFocus = (attempt: number) => {
      if (generation !== focusReaderGeneration.current) return
      const root = mainAreaRef.current
      // The user has moved on (opened the palette, clicked into the
      // terminal or a search box) while the viewer was still loading: don't
      // yank focus back. Keystrokes meant for the palette were landing in
      // the editor — under vim, as commands.
      const now = document.activeElement
      if (now && now !== document.body && now !== startActive && !root?.contains(now)) return
      // The editor's contenteditable beats generic tabindex wrappers: a
      // querySelector with a comma list returns document order, which found
      // an inert wrapper ahead of CodeMirror.
      const target =
        root?.querySelector<HTMLElement>('.cm-content') ??
        root?.querySelector<HTMLElement>('.overflow-auto[tabindex="0"]') ??
        root?.querySelector<HTMLElement>('[tabindex]:not([tabindex="-1"])')
      if (target) {
        target.focus()
        return
      }
      if (attempt < 20) setTimeout(() => tryFocus(attempt + 1), 150)
    }
    setTimeout(() => tryFocus(0), 100)
  }, [])

  const handleFileSelect = useCallback(async (path: string, name: string, opts?: { newTab?: boolean; newWindow?: boolean }) => {
    const type = getFileType(name)
    if (!type) return

    if (opts?.newWindow) {
      let file: OpenFile = { path, name, type }
      if (type === 'weblink') {
        try {
          const data = JSON.parse(await window.electronAPI.readTextFile(path))
          file = { path, name: data.title || name, type: data.type === 'youtube' ? 'youtube' : 'web-article', weblinkData: data }
        } catch { return }
      }
      void window.electronAPI.popoutFile(file)
      return
    }

    // Clear citation highlights when manually selecting a file
    setHighlightBboxes([])
    setHighlightPageNumber(undefined)
    setEpubCitationTarget(undefined)

    // A terminal tab is never hijacked by a file open — route to a new tab,
    // like a browser would for an app view.
    const activeIsTerminal = (splitView && activePanel === 2 ? openFile2 : openFile)?.type === 'terminal'
    if (activeIsTerminal && !opts?.newTab) opts = { ...opts, newTab: true }

    // Opening a different file in a tab is a navigation: record where we were.
    {
      const targetPanel: 1 | 2 = splitView && activePanel === 2 ? 2 : 1
      const curF = targetPanel === 2 ? openFile2 : openFile
      if (!opts?.newTab && curF && curF.path !== path) pushHistory(targetPanel, currentLoc(targetPanel))
    }

    // For .weblink files, read JSON and open as web-article or youtube
    if (type === 'weblink') {
      try {
        const json = await window.electronAPI.readTextFile(path)
        const data = JSON.parse(json)
        const weblinkType = data.type === 'youtube' ? 'youtube' : 'web-article'
        const file = { path, name: data.title || name, type: weblinkType, weblinkData: data }
        if (opts?.newTab) newTab()
        if (splitView && activePanel === 2) {
          setOpenFile2(file as any)
        } else {
          setOpenFile(file as any)
        }
        setCenterCollapsed(false)
        setMruBuffers(prev => {
          const filtered = prev.filter(f => f.path !== path)
          return [file as OpenFile, ...filtered].slice(0, 20)
        })
        if (!(splitView && activePanel === 2)) focusReader()
      } catch {}
      return
    }

    const file = { path, name, type }
    if (opts?.newTab) newTab()
    if (splitView && activePanel === 2) {
      setOpenFile2(file)
    } else {
      setOpenFile(file)
    }
    setCenterCollapsed(false)
    setMruBuffers(prev => {
      const filtered = prev.filter(f => f.path !== path)
      return [file, ...filtered].slice(0, 20)
    })
    if (!(splitView && activePanel === 2)) focusReader()
  }, [splitView, activePanel, newTab, focusReader, openFile, openFile2, pushHistory, currentLoc])

  // Continuously save the tab layout for this library (debounced; localStorage
  // survives releases since installs never touch userData).
  useEffect(() => {
    if (!rootDir || isPopout) return // a popout's tabs aren't the library's session
    // A single empty tab is what every fresh folder-open starts with; saving
    // it would clobber the session you'd want to restore. Empty = no save.
    const trivial = !splitView && tabs1.length === 1 && !tabs1[0]?.file
    if (trivial) return
    const t = setTimeout(() => {
      const session: SavedSession = {
        tabs1: serializeTabs(tabs1), active1: activeTab1,
        tabs2: serializeTabs(tabs2), active2: activeTab2,
        split: splitView,
      }
      try { localStorage.setItem(sessionKey(rootDir), JSON.stringify(session)) } catch {}
    }, 500)
    return () => clearTimeout(t)
  }, [rootDir, isPopout, tabs1, tabs2, activeTab1, activeTab2, splitView])

  // Daily note (Obsidian behavior, but in a daily_notes folder): open
  // daily_notes/YYYY-MM-DD.md, creating it only if missing — an existing
  // note is never overwritten ('wx' flag on the main side).
  // offsetDays: 0 = today, -1 = yesterday, 1 = tomorrow (same semantics for
  // all: created if missing, never overwritten).
  const openDailyNote = useCallback(async (offsetDays: number = 0) => {
    if (!rootDir) return
    const now = new Date()
    // Calendar-day arithmetic in local time (DST-safe, unlike adding 24h).
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays)
    const stamp = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
    const notePath = `${rootDir}/daily_notes/${stamp}.md`
    const res = await window.electronAPI.createFileIfMissing(notePath, `# ${stamp}\n\n`)
    if (!res.ok) {
      showToast('Could not open daily note', res.error || '')
      return
    }
    handleFileSelect(notePath, `${stamp}.md`)
  }, [rootDir, handleFileSelect])

  // The embedded browser's WebContentsView draws above the renderer DOM, so
  // hide it while any overlay (palette, buffer switcher, settings) is open.
  useEffect(() => {
    if (openFile?.type !== 'browser') return
    const overlayOpen = paletteOpen || bufferSwitcherOpen || settingsOpen
    if (overlayOpen) window.electronAPI.browserHide()
    else window.electronAPI.browserShow()
  }, [openFile, paletteOpen, bufferSwitcherOpen, settingsOpen])

  const openBrowser = useCallback((url?: string) => {
    const file: OpenFile = {
      path: 'browser://main',
      name: 'Browser',
      type: 'browser',
      weblinkData: { url: url || 'https://www.google.com', type: 'browser', title: 'Browser', indexHash: '' },
    }
    setOpenFile(file)
    setCenterCollapsed(false)
    setMruBuffers(prev => {
      const filtered = prev.filter(f => f.path !== file.path)
      return [file, ...filtered].slice(0, 20)
    })
  }, [])

  const handleAddUrl = useCallback(async (url: string) => {
    if (!rootDir || !url.trim()) return
    setUrlIndexing(true)
    try {
      const result = await window.electronAPI.indexUrl(rootDir, url.trim(), urlInputDir || undefined)
      if (result.ok && result.weblinkPath) {
        setTreeRefreshKey(k => k + 1)
        // Auto-open the new file — or, for a URL that was already in the
        // library, jump to the existing one instead of silently doing nothing.
        const name = result.weblinkPath.split('/').pop() || ''
        handleFileSelect(result.weblinkPath, name)
      } else if (!result.ok) {
        showToast('Failed to index URL', result.error || 'Unknown error')
      }
    } catch (err: any) {
      showToast('Failed to index URL', String(err.message))
    } finally {
      setUrlIndexing(false)
      setUrlInputOpen(false)
      setUrlInputValue('')
      setUrlInputDir(null)
    }
  }, [rootDir, handleFileSelect, urlInputDir])

  const handleAskAgent = useCallback((prompt: string) => {
    // Type prompt into the terminal (the agent surface)
    setRightCollapsed(false)
    setTimeout(() => {
      terminalFocusRef.current?.()
      const escaped = prompt.replace(/\n/g, ' ').trim()
      // As a bracketed paste, then Enter on its own: typed as a fast burst,
      // Codex took the text for a paste and swallowed the Enter into it.
      terminalWriteRef.current?.(escaped, { paste: true })
      setTimeout(() => {
        terminalWriteRef.current?.('\r')
        terminalFocusRef.current?.()
      }, 250)
    }, 50)
  }, [])

  // Index a document and resolve when it finishes. Never resolves true unless
  // the index actually exists — the agent must not be pointed at a missing one.
  const ensureIndexed = useCallback(async (docPath: string): Promise<boolean> => {
    if (!rootDir) return false

    // Verify the index FILE, not the status cache. The cache is path-keyed and
    // can report "indexed" for a document whose .proread entry was deleted —
    // and this prompt names that exact path to the agent.
    const indexFileFor = async (): Promise<string | null> => {
      try {
        const hash = await window.electronAPI.getFileHash(docPath)
        return hash ? `${rootDir}/.proread/indexes/${hash}/searchable_index.txt` : null
      } catch { return null }
    }
    const indexExists = async (): Promise<boolean> => {
      const f = await indexFileFor()
      if (!f) return false
      try {
        await window.electronAPI.readTextFile(f)
        return true
      } catch { return false }
    }
    if (await indexExists()) return true

    setIndexStatus(prev => new Map(prev).set(docPath, 'indexing'))
    return new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (ok: boolean) => {
        if (settled) return
        settled = true
        removeDone()
        removeError()
        clearTimeout(timer)
        resolve(ok)
      }
      const removeDone = window.electronAPI.onIndexComplete(({ filePath }) => {
        if (filePath === docPath) indexExists().then(finish)
      })
      const removeError = window.electronAPI.onIndexError(({ filePath }) => {
        if (filePath === docPath) finish(false)
      })
      // Don't hang forever if the indexer never reports back.
      const timer = setTimeout(() => finish(false), 5 * 60 * 1000)
      window.electronAPI.indexPdf(rootDir, docPath).catch(() => finish(false))
    })
  }, [rootDir])

  // Notes pane: the annotation sidecar opens beside the book in split view,
  // so highlights and the passages they came from are visible together.
  // Where to return when Notes is toggled back off (state, not a ref, so the
  // header can offer the way back).
  const [notesReturnTo, setNotesReturnTo] = useState<OpenFile | null>(null)

  const handleToggleNotes = useCallback(async (docPath: string) => {
    const sidecar = `${docPath}.md`
    const name = sidecar.split('/').pop() || 'notes.md'

    // Notes take over the reading pane rather than splitting it — a split
    // leaves neither the chapter nor the notes enough room to read.
    if (openFile?.path === sidecar) {
      if (notesReturnTo) setOpenFile(notesReturnTo)
      setNotesReturnTo(null)
      return
    }

    // Create an empty sidecar the first time, so the pane is never blank-on-error
    try {
      await window.electronAPI.readTextFile(sidecar)
    } catch {
      try {
        const hash = await window.electronAPI.getFileHash(docPath)
        const base = docPath.split('/').pop() || ''
        await window.electronAPI.writeTextFile(
          sidecar,
          `---\nsource: ${base}\nhash: ${hash || ''}\n---\n\n`
        )
      } catch {}
    }

    if (openFile && openFile.path !== sidecar) setNotesReturnTo(openFile)
    setOpenFile({ path: sidecar, name, type: 'markdown' })
    setMdViewMode('preview')
    setActivePanel(1)
    setCenterCollapsed(false)
  }, [openFile, notesReturnTo])

  // Right-click a PDF/EPUB → have the agent build a referenced kmap next to it
  const handleCreateKmapFromDoc = useCallback(async (docPath: string) => {
    const docName = docPath.split('/').pop() || docPath
    const kmapPath = docPath.replace(/\.(pdf|epub)$/i, '.kmap')

    // The prompt tells the agent exactly where the index is, so the index has
    // to exist first — otherwise the agent hunts for a path that isn't there.
    const indexed = await ensureIndexed(docPath)
    if (!indexed) {
      setNotice({
        title: `Couldn't index ${docName}`,
        body: 'A knowledge map needs the document indexed first. Check ~/Library/Logs/Proread/main.log, then try again.',
      })
      return
    }

    let hashLine = ''
    try {
      const hash = await window.electronAPI.getFileHash(docPath)
      if (hash) hashLine = `Its index hash is ${hash} — its full-text index is at .proread/indexes/${hash}/searchable_index.txt. `
    } catch {}
    handleAskAgent(
      `Create a knowledge map of the document "${docName}" (${docPath}).\n\n` +
      `Write a NEW file at ${kmapPath} following the Knowledge Maps skill in this workspace's AGENTS.md/CLAUDE.md exactly. ` +
      hashLine +
      `Read the document through its index (grep the searchable_index.txt — never the raw pdf/epub) and build a well-referenced map: ` +
      `one root node titled after the document, children for its main themes/sections, grandchildren where a theme has distinct sub-points. ` +
      `Every node needs data.color, data.summary, data.tags; every summary that states something from the document must carry ` +
      `[cite:HASH:BLOCK_ID] markers using REAL block ids found in the index — never invent block ids. ` +
      `Keep summaries to one or two sentences; put depth in data.details. When done, tell me the node count.`
    )
  }, [handleAskAgent, ensureIndexed])

  const handleSetChatInput = useCallback((text: string) => {
    setRightCollapsed(false)
    setTimeout(() => {
      terminalFocusRef.current?.()
      const escaped = text.replace(/\n/g, ' ').trim()
      terminalWriteRef.current?.(escaped + ' ')
      setTimeout(() => terminalFocusRef.current?.(), 50)
    }, 50)
  }, [])

  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const applyCitationTarget = useCallback((target: PendingCitationTarget) => {
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current)

    if (target.kind === 'pdf') {
      setHighlightBboxes([{
        x: target.bbox[0],
        y: target.bbox[1],
        width: target.bbox[2],
        height: target.bbox[3]
      }])
      setHighlightPageNumber(target.page)
      setHighlightRequestId(prev => prev + 1)

      highlightTimerRef.current = setTimeout(() => {
        setHighlightBboxes([])
        setHighlightPageNumber(undefined)
      }, 10000)
    } else {
      // EPUB / HTML / YouTube — let EpubViewer handle scroll + highlight
      setEpubCitationTarget({
        chunkFile: target.chunkFile,
        divId: target.divId,
        requestId: Date.now(),
        hash: target.hash,
        blockId: target.blockId,
        text: target.text,
        href: target.href,
      })
    }
  }, [])

  const pendingCitationRef = useRef<PendingCitationTarget | null>(null)

  const handleDocumentReady = useCallback(() => {
    const target = pendingCitationRef.current
    if (target) {
      applyCitationTarget(target)
      pendingCitationRef.current = null
      setPendingCitationTarget(null)
    }
  }, [applyCitationTarget])

  // Open a file recording back-stack history (citation jumps must be
  // returnable via goBack, same as normal file opens)
  const openFileRecordingHistory = useCallback((file: OpenFile) => {
    // Citations never hijack an active terminal tab either.
    if (openFile?.type === 'terminal') newTab(1)
    setOpenFile(file)
    setCenterCollapsed(false)
    setMruBuffers(prev => {
      const filtered = prev.filter(f => f.path !== file.path)
      return [file, ...filtered].slice(0, 20)
    })
  }, [openFile, newTab])

  const handleCitationClick = useCallback(async (hash: string, blockId: string) => {
    if (!rootDir) return
    const result = await window.electronAPI.resolveCitation(rootDir, hash, blockId)
    if (!result) return

    // A citation jump is a navigation discontinuity — record the source.
    pushHistory(1, currentLoc(1))

    const target: PendingCitationTarget =
      result.documentType === 'epub' || result.documentType === 'html' || result.documentType === 'youtube'
        ? { kind: 'epub', filePath: result.filePath, chunkFile: result.chunkFile, divId: result.divId, hash, blockId: result.blockId, text: result.text, href: result.href }
        : { kind: 'pdf', filePath: result.filePath, page: result.page, bbox: result.bbox }

    const needsOpen = result.filePath && (!openFile || openFile.path !== result.filePath)

    if (target.kind === 'epub') {
      // EpubViewer reads epubCitationTarget on mount/update — apply directly.
      applyCitationTarget(target)
      if (needsOpen && result.filePath) {
        const fileName = result.filePath.split('/').pop() || ''
        const type = getFileType(fileName)
        if (type) openFileRecordingHistory({ path: result.filePath, name: fileName, type })
      }
      return
    }

    // PDF: route through pendingCitationRef + handleDocumentReady when opening a new file.
    if (needsOpen && result.filePath) {
      const fileName = result.filePath.split('/').pop() || ''
      const type = getFileType(fileName)
      if (type) {
        pendingCitationRef.current = target
        setPendingCitationTarget(target)
        setHighlightBboxes([])
        setHighlightPageNumber(undefined)
        openFileRecordingHistory({ path: result.filePath, name: fileName, type })
        return
      }
    }

    setHighlightBboxes([])
    setHighlightPageNumber(undefined)
    setPendingCitationTarget(null)

    requestAnimationFrame(() => {
      applyCitationTarget(target)
    })
  }, [applyCitationTarget, rootDir, openFile, openFileRecordingHistory, pushHistory, currentLoc])

  // A search hit on an indexed document (pdf/epub/url) can deep-link to the
  // exact block via the citation machinery; plain-text hits just open the file.
  const handleSearchHit = useCallback((hit: SearchHit) => {
    const name = hit.filePath.split('/').pop() || hit.filePath
    // No blockId = a filename/path match (not a passage): just open the file.
    if (hit.docHash.startsWith('txt-') || !hit.blockId) {
      handleFileSelect(hit.filePath, name)
    } else {
      handleCitationClick(hit.docHash, hit.blockId)
    }
  }, [handleFileSelect, handleCitationClick])

  // --- Resize logic ---
  // A panel-edge drag follows the pointer across the whole window. Embedded
  // frames (the EPUB reader, the browser viewer) receive mouse events of their
  // own, so while the pointer is over one the app sees no moves and no
  // release: the panel stops following and the drag sticks. For the length of
  // the drag, frames don't take the pointer (see .panel-resizing in globals.css).
  const startPanelDrag = useCallback((e: React.MouseEvent, onMove: (dx: number) => void) => {
    e.preventDefault()
    const startX = e.clientX
    const move = (ev: MouseEvent) => onMove(ev.clientX - startX)
    const end = () => {
      document.removeEventListener('mousemove', move)
      document.removeEventListener('mouseup', end)
      window.removeEventListener('blur', end)
      document.body.classList.remove('panel-resizing')
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.addEventListener('mousemove', move)
    document.addEventListener('mouseup', end)
    // Letting go outside the window (or switching apps) ends the drag too.
    window.addEventListener('blur', end)
    document.body.classList.add('panel-resizing')
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }, [])

  // Neither side panel may squeeze the reading pane below a usable width
  // (the terminal used to be able to cover it entirely).
  const MIN_READING_WIDTH = 360
  const handleLeftResize = useCallback((e: React.MouseEvent) => {
    const startWidth = leftWidth
    const others = (rightCollapsed ? 0 : rightWidth) + MIN_READING_WIDTH
    startPanelDrag(e, (dx) => setLeftWidth(Math.max(150, Math.min(500, window.innerWidth - others, startWidth + dx))))
  }, [leftWidth, rightWidth, rightCollapsed, startPanelDrag])

  const handleRightResize = useCallback((e: React.MouseEvent) => {
    const startWidth = rightWidth
    const others = (leftCollapsed ? 0 : leftWidth) + MIN_READING_WIDTH
    startPanelDrag(e, (dx) => setRightWidth(Math.max(300, Math.min(window.innerWidth - others, startWidth - dx))))
  }, [rightWidth, leftWidth, leftCollapsed, startPanelDrag])

  // Top-bar ingredients. Normal mode composes them into one full-width bar;
  // with tabs.autoHide the sidebar and terminal keep their header rows
  // in-flow (buttons stay reachable, traffic lights stay cleared) and ONLY
  // the center tab strips hide, revealing on hover — the center is the only
  // place the reclaimed height benefits reading.
  const sidebarHeaderInner = (
    <>
      {/* Clearance for the traffic lights — which don't exist in fullscreen,
          where the reclaimed space keeps the buttons from spilling over. */}
      <div className={windowFullscreen ? 'pl-2' : 'pl-16'} />
      <div className="no-drag flex items-center gap-0.5">
        <button
          onClick={() => openPalette('root')}
          className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
          title="Command palette (⌘⇧P)"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3" />
          </svg>
        </button>
        <button
          onClick={() => {
            if (sidebarView === 'search') setSidebarView('files')
            else openSidebarSearch()
          }}
          className={`p-1 rounded hover:bg-secondary transition-colors ${sidebarView === 'search' ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
          title="Search in files (⌘⇧F)"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
        </button>
        <button
          onClick={() => openDailyNote()}
          className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
          title="Open today's daily note"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="4" width="18" height="18" rx="2" />
            <line x1="16" y1="2" x2="16" y2="6" />
            <line x1="8" y1="2" x2="8" y2="6" />
            <line x1="3" y1="10" x2="21" y2="10" />
          </svg>
        </button>
        <button
          onClick={toggleSplitView}
          className={`p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors ${splitView ? 'bg-secondary text-foreground' : ''}`}
          title={splitView ? 'Single panel view (⌘\\)' : 'Split view, two panels (⌘\\)'}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <line x1="12" y1="3" x2="12" y2="21" />
          </svg>
        </button>
        <button
          onClick={() => setLeftCollapsed(true)}
          className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
          title="Hide sidebar (⌘B)"
        >
          <SidebarToggleIcon open />
        </button>
      </div>
    </>
  )

  const terminalHeaderInner = (
    <>
      <div ref={setTerminalStripEl} className="no-drag flex-1 min-w-0 mr-2" />
      <div className="no-drag flex items-center gap-0.5 shrink-0">
        <button
          onClick={toggleTerminalFullscreen}
          className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
          title="Terminal fullscreen (⌘⇧J)"
        >
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 3H5a2 2 0 0 0-2 2v3" />
            <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
            <path d="M3 16v3a2 2 0 0 0 2 2h3" />
            <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
          </svg>
        </button>
        <button
          onClick={() => setRightCollapsed(true)}
          className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
          title="Hide terminal (⌘L)"
        >
          <TerminalToggleIcon open />
        </button>
      </div>
    </>
  )

  const tabStrips = (
    <div className="h-8 flex-1 min-w-0 flex">
      <div className="flex-1 min-w-0">
        <TabStrip
          tabs={tabs1}
          active={activeTab1}
          onSelect={(i) => selectTab(1, i)}
          onClose={(i) => closeTab(1, i)}
          onNew={() => newTab(1)}
          onPopOut={(i) => void popOutTab(1, i)}
          padLeft={tabsAutoHide && leftCollapsed ? AUTOHIDE_TABSTRIP_PAD : undefined}
        />
      </div>
      {splitView && (
        <>
          <div className="w-px self-stretch bg-border" />
          <div className="flex-1 min-w-0">
            <TabStrip
              tabs={tabs2}
              active={activeTab2}
              onSelect={(i) => selectTab(2, i)}
              onClose={(i) => closeTab(2, i)}
              onNew={() => newTab(2)}
              onPopOut={(i) => void popOutTab(2, i)}
            />
          </div>
        </>
      )}
    </div>
  )

  const renderTopBar = () => (
    <div className="drag-region h-8 flex shrink-0" style={{ background: 'var(--sidebar)', boxShadow: 'inset 0 -1px 0 0 var(--border)' }}>
      {!leftCollapsed ? (
        <div className={`h-full flex items-center px-3 justify-between shrink-0 zen-fadeable${panelsFaded ? ' zen-faded' : ''}`} style={{ width: leftWidth + 4 }}>
          {sidebarHeaderInner}
        </div>
      ) : isPopout ? (
        <div className="h-full shrink-0" style={{ width: TRAFFIC_LIGHTS_CLEARANCE }} />
      ) : (
        <div className="h-full flex items-center shrink-0" style={{ paddingLeft: TRAFFIC_LIGHTS_CLEARANCE }}>
          <button
            onClick={() => setLeftCollapsed(false)}
            className="no-drag p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
            title="Show sidebar (⌘B)"
          >
            <SidebarToggleIcon open={false} />
          </button>
        </div>
      )}
      {!centerCollapsed && tabStrips}
      {isPopout ? null : rightCollapsed ? (
        <div className="h-full flex items-center px-1 shrink-0">
          <button
            onClick={() => setRightCollapsed(false)}
            className="no-drag p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
            title="Show terminal (⌘L)"
          >
            <TerminalToggleIcon open={false} />
          </button>
        </div>
      ) : (
        <div
          className={`h-full flex items-center justify-between px-4 shrink-0 zen-fadeable${panelsFaded ? ' zen-faded' : ''}`}
          style={centerCollapsed ? { flex: 1 } : { width: rightWidth + 4 }}
        >
          {terminalHeaderInner}
        </div>
      )}
    </div>
  )

  return (
    <div className="relative flex flex-col h-screen w-screen overflow-hidden">
    {/* THE top bar: one full-width row whose segments are width-synced to the
        columns below (sidebar | tabs | terminal). Columns render no header
        rows of their own, so the band can never misalign. Auto-hide removes
        the whole bar from the flow and reveals it as an overlay on hover. */}
    {!tabsAutoHide && renderTopBar()}
    <div className="flex flex-1 min-h-0 overflow-hidden">
      {/* Settings Modal */}
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        theme={theme}
        setTheme={setTheme}
        vimEnabled={vimEnabled}
        setVimEnabled={setVimEnabled}
        terminalThemeId={effectiveTerminalThemeId}
        terminalThemeFollow={terminalThemeFollow}
        onSelectTerminalTheme={selectTerminalTheme}
        onToggleTerminalThemeFollow={toggleTerminalThemeFollow}
        tabsAutoHide={tabsAutoHide}
        appIcon={appIcon}
        configError={configError}
        onOpenConfigFile={async () => {
          const p = await window.electronAPI.openConfigFile()
          setSettingsOpen(false)
          handleFileSelect(p, 'settings.json')
        }}
      />

      {/* Transient notice toast */}
      {notice && (
        <div
          className="fixed bottom-8 right-4 z-[9998] rounded-lg px-4 py-3 max-w-[380px]"
          style={{
            background: 'var(--card)',
            color: 'var(--card-foreground)',
            border: '1px solid var(--border)',
            boxShadow: '0 8px 30px rgba(0,0,0,0.35)',
          }}
        >
          <div className="text-xs font-medium mb-1">{notice.title}</div>
          <div className="text-[11px] mb-2" style={{ color: 'var(--muted-foreground)' }}>
            {notice.body}
          </div>
          <button
            onClick={() => setNotice(null)}
            className="text-[11px] transition-colors"
            style={{ background: 'transparent', border: 'none', color: 'var(--muted-foreground)', cursor: 'pointer', padding: 0 }}
          >
            Got it
          </button>
        </div>
      )}

      {/* URL Input Dialog */}
      {urlInputOpen && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50" onClick={() => { setUrlInputOpen(false); setUrlInputValue('') }}>
          <div
            className="rounded-lg p-4 w-[480px]"
            style={{
              background: 'var(--card)',
              color: 'var(--card-foreground)',
              border: '1px solid var(--border)',
              boxShadow: '0 8px 30px rgba(0,0,0,0.35)',
            }}
            onClick={e => e.stopPropagation()}
          >
            <h3 className="text-sm font-medium mb-2">Add URL</h3>
            <p className="text-xs text-muted-foreground mb-3">Paste an article or YouTube URL to add to {urlInputDir ? `“${urlInputDir.split('/').pop()}”` : 'your library'}.</p>
            <input
              autoFocus
              type="url"
              placeholder="https://..."
              value={urlInputValue}
              onChange={e => setUrlInputValue(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && urlInputValue.trim()) handleAddUrl(urlInputValue); if (e.key === 'Escape') { setUrlInputOpen(false); setUrlInputValue('') } }}
              className="w-full px-3 py-2 text-sm rounded-md border bg-input text-foreground outline-none focus:ring-1 focus:ring-primary"
              disabled={urlIndexing}
            />
            <div className="flex justify-end gap-2 mt-3">
              <button
                onClick={() => { setUrlInputOpen(false); setUrlInputValue('') }}
                className="px-3 py-1.5 text-sm rounded-md hover:bg-secondary transition-colors"
                disabled={urlIndexing}
              >
                Cancel
              </button>
              <button
                onClick={() => handleAddUrl(urlInputValue)}
                className="px-3 py-1.5 text-sm rounded-md bg-primary text-primary-foreground hover:opacity-90 transition-colors disabled:opacity-50"
                disabled={!urlInputValue.trim() || urlIndexing}
              >
                {urlIndexing ? 'Fetching...' : 'Add'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Buffer Switcher (Ctrl+Tab) */}
      {bufferSwitcherOpen && (
        <BufferSwitcher
          buffers={mruBuffers}
          selectedIndex={bufferSwitcherIndex}
          onSelect={selectBuffer}
          onClose={() => setBufferSwitcherOpen(false)}
        />
      )}

      {/* Command Palette */}
      <CommandPalette
        open={paletteOpen}
        onClose={closePalette}
        mode={paletteMode}
        setMode={setPaletteMode}
        theme={theme}
        setTheme={setTheme}
        rootDir={rootDir}
        switchToFolder={switchToFolder}
        openNewFolder={handleOpenFolder}
        allFiles={allFiles}
        onFileSelect={handleFileSelect}
        leftCollapsed={leftCollapsed}
        rightCollapsed={rightCollapsed}
        toggleLeft={() => setLeftCollapsed(prev => !prev)}
        toggleRight={() => setRightCollapsed(prev => !prev)}
        zenMode={zenMode}
        toggleZen={() => setZenMode(prev => !prev)}
        toggleTerminalFullscreen={toggleTerminalFullscreen}
        terminalThemeId={effectiveTerminalThemeId}
        terminalThemeFollow={terminalThemeFollow}
        selectTerminalTheme={selectTerminalTheme}
        toggleTerminalThemeFollow={toggleTerminalThemeFollow}
        openBrowser={openBrowser}
        openSettings={() => setSettingsOpen(true)}
        openNewTab={() => newTab()}
        onSearchHit={handleSearchHit}
        openAddUrl={() => { if (rootDir) { setUrlInputDir(null); setUrlInputOpen(true) } }}
        openTerminalTab={openTerminalTab}
        openDailyNote={openDailyNote}
        restoreTabs={restoreTabs}
        refreshFiles={() => setTreeRefreshKey(k => k + 1)}
        openFolderInNewWindow={openFolderInNewWindow}
        popOutActiveTab={popOutActiveTab}
        isPopout={isPopout}
      />

      {/* Left panel — File Tree (collapsible). When collapsed the rail
          disappears entirely; an Obsidian-style expand button floats over the
          top-left of the center panel instead (see below). */}
      {!leftCollapsed && (
        <>
          <div className={`flex flex-col zen-fadeable${panelsFaded ? ' zen-faded' : ''}`} style={{ width: leftWidth, background: 'var(--sidebar)' }}>
            {tabsAutoHide && (
              <div className="drag-region h-8 flex items-center px-3 shrink-0 justify-between" style={{ boxShadow: 'inset 0 -1px 0 0 var(--border)' }}>
                {sidebarHeaderInner}
              </div>
            )}
            <div className="flex-1 overflow-auto border-r">
              {rootDir && sidebarView === 'search' ? (
                <SearchPanel
                  rootDir={rootDir}
                  onHit={handleSearchHit}
                  query={sidebarSearchQuery}
                  setQuery={setSidebarSearchQuery}
                  focusKey={sidebarSearchFocusKey}
                  onClose={() => setSidebarView('files')}
                />
              ) : rootDir ? (
                <FileTree rootDir={rootDir} onFileSelect={handleFileSelect} indexStatus={indexStatus} refreshKey={treeRefreshKey} onCreateKmap={handleCreateKmapFromDoc} activePath={(splitView && activePanel === 2 ? openFile2 : openFile)?.path} onAddUrl={(dir) => { setUrlInputDir(dir); setUrlInputOpen(true) }} sortBy={treeSortBy} onSetSortBy={(v) => { setTreeSortBy(v); void window.electronAPI.setConfigKey('tree.sortBy', v) }} onSwitchFolder={() => openPalette('folder')} />
              ) : (
                <div className="flex flex-col items-center justify-center h-full gap-3 p-4">
                  <p className="text-sm text-muted-foreground text-center">
                    Open a folder to get started
                  </p>
                  <button
                    onClick={handleOpenFolder}
                    className="no-drag px-3 py-1.5 text-sm rounded-md bg-primary text-primary-foreground hover:opacity-90"
                  >
                    Open Folder
                  </button>
                </div>
              )}
            </div>

          </div>

          {/* Left resize handle. Top 40px painted sidebar-color so the tab-bar
              row runs unbroken across the panel seams. */}
          <div
            className={`w-1 cursor-col-resize hover:bg-primary/20 transition-colors shrink-0 zen-fadeable${panelsFaded ? ' zen-faded' : ''}`}
            onMouseDown={handleLeftResize}
            data-testid="left-panel-resize"
          />
        </>
      )}

      {/* Center panel — Viewer (hideable) */}
      {!centerCollapsed && (
        <div
          className="flex-1 flex min-w-0 relative"
          onMouseEnter={() => setCursorInCenter(true)}
          onMouseLeave={() => setCursorInCenter(false)}
        >
        <div
          className={`flex-1 flex flex-col min-w-0 relative${tabsAutoHide && leftCollapsed ? ' left-rail-hidden' : ''}`}
          onMouseDown={() => splitView && setActivePanel(1)}
          style={splitView && activePanel === 1 ? { boxShadow: 'inset 0 2px 0 0 var(--primary)' } : undefined}
        >
                    {/* Drag region for files without their own toolbar (PDF and EPUB have their own) */}
          {(!openFile || (openFile.type !== 'pdf' && openFile.type !== 'epub' && openFile.type !== 'web-article' && openFile.type !== 'youtube')) && (
            <div className="drag-region h-8 flex items-center justify-between px-4 shrink-0">
              <div className="no-drag flex items-center gap-1.5 min-w-0">
                <NavArrows
                  canBack={(tabs1[activeTab1]?.back.length ?? 0) > 0}
                  canForward={(tabs1[activeTab1]?.forward.length ?? 0) > 0}
                  onBack={() => historyGo(1, -1)}
                  onForward={() => historyGo(1, 1)}
                />
                {notesReturnTo && openFile?.path === `${notesReturnTo.path}.md` ? (
                  <button
                    data-testid="notes-back"
                    onClick={() => handleToggleNotes(notesReturnTo.path)}
                    className="flex items-center gap-1 text-sm font-medium truncate rounded px-1 -mx-1 hover:bg-secondary transition-colors"
                    title={`Back to ${notesReturnTo.name}`}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="15 18 9 12 15 6" />
                    </svg>
                    <span className="truncate">Notes — {notesReturnTo.name}</span>
                  </button>
                ) : (
                  <span className="text-sm font-medium truncate">
                    {openFile ? openFile.name : ''}
                  </span>
                )}
              </div>
              <div className="no-drag flex items-center gap-1">
                {openFile?.type === 'markdown' && (
                  <div className="flex items-center gap-1 text-xs">
                    <button
                      onClick={() => setMdViewMode('editor')}
                      className={`px-2 py-0.5 rounded transition-colors ${
                        mdViewMode === 'editor'
                          ? 'bg-secondary text-foreground'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      Markdown
                    </button>
                    <button
                      onClick={() => setMdViewMode('preview')}
                      className={`px-2 py-0.5 rounded transition-colors ${
                        mdViewMode === 'preview'
                          ? 'bg-secondary text-foreground'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      Preview
                    </button>
                    {mdViewMode === 'preview' && <TextWidthButton value={textWidth} onChange={setTextWidth} />}
                  </div>
                )}
                {openFile?.type === 'kmap' && (
                  <div className="flex items-center gap-1 text-xs">
                    <button
                      onClick={() => setKmapViewMode('map')}
                      className={`px-2 py-0.5 rounded transition-colors ${
                        kmapViewMode === 'map'
                          ? 'bg-secondary text-foreground'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      Map
                    </button>
                    <button
                      onClick={() => setKmapViewMode('json')}
                      className={`px-2 py-0.5 rounded transition-colors ${
                        kmapViewMode === 'json'
                          ? 'bg-secondary text-foreground'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      JSON
                    </button>
                  </div>
                )}
                <button
                  onClick={() => setCenterCollapsed(true)}
                  className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
                  title="Close viewer"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </div>
            </div>
          )}
          <div ref={mainAreaRef} tabIndex={-1} data-reading-panel="1" className="flex-1 min-h-0 overflow-hidden relative" style={{ outline: 'none' }}>
            {tabs1.filter(t => t.file?.type === 'terminal').map(t => (
              <div
                key={t.file!.path}
                className="absolute inset-0 z-10"
                style={{ display: openFile?.path === t.file!.path ? 'block' : 'none' }}
              >
                <TerminalTabView ptyId={t.file!.ptyId!} theme={effectiveTerminalTheme.theme} fontSize={terminalFontSize} active={openFile?.path === t.file!.path} />
              </div>
            ))}
            <ViewerPanel readingZoom={readingZoom} file={openFile?.type === 'terminal' ? null : openFile} onAskAgent={handleAskAgent} onSetChatInput={handleSetChatInput} onFileSelect={handleFileSelect} currentPage={currentPage} onPageChange={setCurrentPage} onDocumentReady={handleDocumentReady} highlightBboxes={highlightBboxes} highlightPageNumber={highlightPageNumber} highlightRequestId={highlightRequestId} epubCitationTarget={epubCitationTarget} vimEnabled={vimEnabled} mdViewMode={mdViewMode} textWidth={textWidth} kmapViewMode={kmapViewMode} onCitationClick={handleCitationClick} onClose={() => (isPopout ? window.close() : setCenterCollapsed(true))} onGoBack={() => historyGo(1, -1)} canGoBack={(tabs1[activeTab1]?.back.length ?? 0) > 0} onGoForward={() => historyGo(1, 1)} canGoForward={(tabs1[activeTab1]?.forward.length ?? 0) > 0} onJump={(f, fromPage, fromLocator) => pushHistory(1, { file: f, page: fromPage, locator: fromLocator })} rootDir={rootDir || undefined} onToggleNotes={handleToggleNotes} onOpenPageInNewTab={(f, page) => { newTab(1); setOpenFile({ ...f, initialPage: page }) }} />
          </div>
          {findOpen && <FindBar containerRef={mainAreaRef} onClose={() => setFindOpen(false)} />}
                  </div>
        {splitView && (
          <>
            <div className="w-px bg-border shrink-0" />
            <div
              className="flex-1 flex flex-col min-w-0 relative"
              onMouseDown={() => setActivePanel(2)}
              style={activePanel === 2 ? { boxShadow: 'inset 0 2px 0 0 var(--primary)' } : undefined}
            >
                            {(!openFile2 || (openFile2.type !== 'pdf' && openFile2.type !== 'epub' && openFile2.type !== 'web-article' && openFile2.type !== 'youtube')) && (
                <div className="drag-region h-8 flex items-center justify-between px-4 shrink-0">
                  <div className="no-drag flex items-center gap-1.5 min-w-0">
                    <NavArrows
                      canBack={(tabs2[activeTab2]?.back.length ?? 0) > 0}
                      canForward={(tabs2[activeTab2]?.forward.length ?? 0) > 0}
                      onBack={() => historyGo(2, -1)}
                      onForward={() => historyGo(2, 1)}
                    />
                    <span className="text-sm font-medium truncate">
                      {openFile2 ? openFile2.name : 'Select a file (panel 2)'}
                    </span>
                  </div>
                  <div className="no-drag flex items-center gap-1">
                  {openFile2?.type === 'markdown' && (
                    <div className="flex items-center gap-1 text-xs mr-1">
                      <button
                        onClick={() => setMdViewMode('editor')}
                        className={`px-2 py-0.5 rounded transition-colors ${
                          mdViewMode === 'editor' ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        Markdown
                      </button>
                      <button
                        onClick={() => setMdViewMode('preview')}
                        className={`px-2 py-0.5 rounded transition-colors ${
                          mdViewMode === 'preview' ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        Preview
                      </button>
                      {mdViewMode === 'preview' && <TextWidthButton value={textWidth} onChange={setTextWidth} />}
                    </div>
                  )}
                  <button
                    onClick={() => { setSplitView(false); setOpenFile2(null); setTabs2([emptyTab()]); setActiveTab2(0); setActivePanel(1) }}
                    className="no-drag p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
                    title="Close panel 2"
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                  </div>
                </div>
              )}
              <div data-reading-panel="2" className="flex-1 min-h-0 overflow-hidden relative">
                {tabs2.filter(t => t.file?.type === 'terminal').map(t => (
                  <div
                    key={t.file!.path}
                    className="absolute inset-0 z-10"
                    style={{ display: openFile2?.path === t.file!.path ? 'block' : 'none' }}
                  >
                    <TerminalTabView ptyId={t.file!.ptyId!} theme={effectiveTerminalTheme.theme} fontSize={terminalFontSize} active={openFile2?.path === t.file!.path} />
                  </div>
                ))}
                <ViewerPanel
                  readingZoom={readingZoom}
                  file={openFile2?.type === 'terminal' ? null : openFile2}
                  onAskAgent={handleAskAgent}
                  onSetChatInput={handleSetChatInput}
                  onFileSelect={handleFileSelect}
                  currentPage={currentPage2}
                  onPageChange={setCurrentPage2}
                  vimEnabled={vimEnabled}
                  mdViewMode={mdViewMode}
                  textWidth={textWidth}
                  kmapViewMode={kmapViewMode}
                  onCitationClick={handleCitationClick}
                  onClose={() => { setSplitView(false); setOpenFile2(null); setTabs2([emptyTab()]); setActiveTab2(0); setActivePanel(1) }}
                  rootDir={rootDir || undefined}
                  onOpenPageInNewTab={(f, page) => { newTab(2); setOpenFile2({ ...f, initialPage: page }) }}
                  onGoBack={() => historyGo(2, -1)}
                  canGoBack={(tabs2[activeTab2]?.back.length ?? 0) > 0}
                  onGoForward={() => historyGo(2, 1)}
                  canGoForward={(tabs2[activeTab2]?.forward.length ?? 0) > 0}
                  onJump={(f, fromPage, fromLocator) => pushHistory(2, { file: f, page: fromPage, locator: fromLocator })}
                />
              </div>
            </div>
          </>
        )}
        {tabsAutoHide && (
          <HoverRevealTabs>
            <div className="relative" style={{ background: 'var(--sidebar)', boxShadow: 'inset 0 -1px 0 0 var(--border)' }}>
              {tabStrips}
              {leftCollapsed && !isPopout && (
                <button
                  onClick={() => setLeftCollapsed(false)}
                  className="no-drag absolute p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
                  style={{ top: 3, left: TRAFFIC_LIGHTS_CLEARANCE }}
                  title="Show sidebar (⌘B)"
                >
                  <SidebarToggleIcon open={false} />
                </button>
              )}
              {rightCollapsed && !isPopout && (
                <button
                  onClick={() => setRightCollapsed(false)}
                  className="no-drag absolute p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
                  style={{ top: 3, right: 8 }}
                  title="Show terminal (⌘L)"
                >
                  <TerminalToggleIcon open={false} />
                </button>
              )}
            </div>
          </HoverRevealTabs>
        )}
        </div>
      )}

      {/* Right panel — Chat + Terminal tabs (collapsible).
          The panel is always mounted (hidden via CSS when collapsed) so the
          terminal PTY and chat state survive collapsing with ⌘L. */}
      {/* Right resize handle (hidden when center is collapsed since right fills the space) */}
      {!rightCollapsed && !centerCollapsed && !isPopout && (
        <div
          className={`w-1 cursor-col-resize hover:bg-primary/20 transition-colors shrink-0 zen-fadeable${panelsFaded ? ' zen-faded' : ''}`}
          onMouseDown={handleRightResize}
          data-testid="right-panel-resize"
        />
      )}

          {!isPopout && <div
            className={`flex flex-col h-full zen-fadeable${panelsFaded ? ' zen-faded' : ''}`}
            style={{
              background: 'var(--sidebar)',
              display: rightCollapsed && !terminalFullscreen ? 'none' : 'flex',
              ...(centerCollapsed ? { flex: 1, minHeight: 0 } : { width: rightWidth, minHeight: 0 }),
            }}
          >
            {tabsAutoHide && (
              <div className="drag-region h-8 flex items-center justify-between px-4 shrink-0" style={{ boxShadow: 'inset 0 -1px 0 0 var(--border)', borderLeft: '1px solid var(--border)' }}>
                {terminalHeaderInner}
              </div>
            )}
            <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', justifyContent: 'center', borderLeft: '1px solid var(--border)' }}>
              <div style={{ width: '100%', maxWidth: centerCollapsed ? 768 : undefined, height: '100%', display: 'flex', flexDirection: 'column' }}>
              <div style={terminalFullscreen ? {
                display: 'block',
                position: 'fixed',
                inset: 0,
                zIndex: 100,
                background: effectiveTerminalTheme.theme.background,
              } : {
                display: 'block',
                height: '100%'
              }}>
                <TerminalPanel
                  cwd={rootDir || undefined}
                  onWriteRef={(fn) => { terminalWriteRef.current = fn }}
                  onFocusRef={(fn) => { terminalFocusRef.current = fn }}
                  onCloseTabRef={(fn) => { terminalCloseTabRef.current = fn }}
                  tabStripTarget={terminalFullscreen ? null : terminalStripEl}
                  autoLaunchClaude={false}
                  theme={effectiveTerminalTheme.theme}
                  fontSize={terminalFontSize}
                  onCitationClick={(hash, blockId) => {
                    // Leave fullscreen so the viewer jump is actually visible
                    setTerminalFullscreen(false)
                    handleCitationClick(hash, blockId)
                  }}
                />
                {terminalFullscreen && (
                  <button
                    onClick={toggleTerminalFullscreen}
                    title="Exit terminal fullscreen (⌘⇧J)"
                    style={{
                      position: 'absolute',
                      top: 8,
                      right: 16,
                      zIndex: 1,
                      padding: '4px 8px',
                      fontSize: 10,
                      borderRadius: 4,
                      background: 'rgba(255,255,255,0.08)',
                      color: '#888',
                      border: '1px solid rgba(255,255,255,0.12)',
                    }}
                  >
                    ⌘⇧J to exit
                  </button>
                )}
              </div>
              </div>
            </div>
          </div>}
    </div>
    {/* Global Status Bar */}
    {!isPopout && <StatusBar
      indexStatus={indexStatus}
      rootDir={rootDir}
      totalPdfs={totalPdfs}
      cloudPending={cloudPending}
      onDownloadCloud={() => {
        if (rootDir && cloudPending.length > 0) {
          window.electronAPI.downloadCloudFiles(rootDir, cloudPending.map(f => f.path))
        }
      }}
    />}
    </div>
  )
}
