import { useState, useEffect, useLayoutEffect, useCallback, useRef, createContext, useContext, type CSSProperties } from 'react'
import { showToast } from '../lib/toast'
import { getFileType, CODE_EXTENSIONS } from '../lib/file-types'

/**
 * Pinned folders float to the top of their sibling group. Pins persist in
 * <library>/.proread/pins.json as root-relative paths — per-library data that
 * survives app releases, profile wipes, and the library being moved or synced
 * (an app-side store would pin one machine's absolute paths).
 * Context instead of props: the tree recursion's prop lists are long enough.
 */
const PinsContext = createContext<{ pinned: Set<string>; togglePin: (absPath: string) => void }>({
  pinned: new Set(),
  togglePin: () => {},
})

/** Open/switch-folder action, shown beside the open folder's name (root row only). */
const SwitchFolderContext = createContext<(() => void) | undefined>(undefined)

function pinsFile(rootDir: string): string {
  return `${rootDir}/.proread/pins.json`
}

function usePins(rootDir: string): { pinned: Set<string>; togglePin: (absPath: string) => void } {
  const [pinned, setPinned] = useState<Set<string>>(new Set())
  useEffect(() => {
    let cancelled = false
    setPinned(new Set())
    window.electronAPI
      .readTextFile(pinsFile(rootDir))
      .then((raw) => {
        if (cancelled) return
        const parsed = JSON.parse(raw)
        const rels: string[] = Array.isArray(parsed?.folders) ? parsed.folders.filter((p: unknown) => typeof p === 'string') : []
        setPinned(new Set(rels.map((rel) => `${rootDir}/${rel}`)))
      })
      .catch(() => {}) // no pins file yet
    return () => { cancelled = true }
  }, [rootDir])

  const togglePin = useCallback((absPath: string) => {
    setPinned((prev) => {
      const next = new Set(prev)
      if (next.has(absPath)) next.delete(absPath)
      else next.add(absPath)
      const rels = [...next]
        .filter((p) => p.startsWith(rootDir + '/'))
        .map((p) => p.slice(rootDir.length + 1))
        .sort()
      window.electronAPI
        .mkdir(`${rootDir}/.proread`)
        .then(() => window.electronAPI.writeTextFile(pinsFile(rootDir), JSON.stringify({ folders: rels }, null, 2) + '\n'))
        .catch((err) => showToast('Could not save pins', String(err?.message || err)))
      return next
    })
  }, [rootDir])

  return { pinned, togglePin }
}

export type IndexStatus = 'none' | 'indexing' | 'indexed'

interface FileTreeProps {
  rootDir: string
  onFileSelect: (path: string, name: string, opts?: { newTab?: boolean; newWindow?: boolean }) => void
  indexStatus?: Map<string, IndexStatus>
  refreshKey?: number
  onCreateKmap?: (docPath: string) => void
  /** The file open in the active pane — softly highlighted for orientation. */
  activePath?: string
  /** Open the Add URL dialog targeting this folder. */
  onAddUrl?: (dirPath: string) => void
  sortBy?: TreeSortBy
  onSetSortBy?: (s: TreeSortBy) => void
  /** Open or switch the library folder (button next to the folder name). */
  onSwitchFolder?: () => void
}

interface TreeNode {
  name: string
  path: string
  isDirectory: boolean
  mtimeMs?: number
  // Cloud-only placeholder: content not downloaded yet; opening it downloads
  cloudOnly?: boolean
}

export type TreeSortBy = 'name' | 'modified' | 'kind'

/** Finder-style orderings. Folders always sort before files. */
function sortEntries<T extends TreeNode>(entries: T[], sortBy: TreeSortBy): T[] {
  const byName = (a: T, b: T) => a.name.localeCompare(b.name)
  const cmp: (a: T, b: T) => number =
    sortBy === 'modified'
      ? (a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0) || byName(a, b)
      : sortBy === 'kind'
        ? (a, b) => {
            const ext = (n: string) => (n.includes('.') ? n.split('.').pop()!.toLowerCase() : '')
            return ext(a.name).localeCompare(ext(b.name)) || byName(a, b)
          }
        : byName
  return [...entries].sort((a, b) => {
    if (a.isDirectory && !b.isDirectory) return -1
    if (!a.isDirectory && b.isDirectory) return 1
    return cmp(a, b)
  })
}

// All file icons are monochrome line glyphs drawn in currentColor — the tree
// stays quiet and file identity comes from the glyph shape, not hue. The one
// exception is the PDF icon's Acrobat-red tint (see PdfIcon).
const iconStyle: CSSProperties = { display: 'inline-block', verticalAlign: 'middle', position: 'relative', top: '-1px' }

function YouTubeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" style={iconStyle} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="5" width="20" height="14" rx="3" />
      <polygon points="10,9 10,15 15,12" fill="currentColor" stroke="none" />
    </svg>
  )
}

// Acrobat-style: file with a bold PDF label, tinted toward Acrobat red — the
// one deliberate color exception in the pack, because PDFs dominate a reading
// library and deserve at-a-glance identity.
function PdfIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" style={{ ...iconStyle, color: 'color-mix(in srgb, #e5484d 72%, var(--muted-foreground))' }} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <text x="12" y="19.5" textAnchor="middle" fontSize="9" fontWeight="900" fill="currentColor" stroke="none" style={{ letterSpacing: '-0.4px' }} fontFamily="ui-sans-serif, system-ui, sans-serif">PDF</text>
    </svg>
  )
}

function CodeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" style={iconStyle} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="8 6 3 12 8 18" />
      <polyline points="16 6 21 12 16 18" />
    </svg>
  )
}

function EpubIcon() {
  return (
    <svg viewBox="0 0 20 16" width="13" height="11" style={iconStyle} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <path d="M10 3C8 1.5 5 1 2 1v11c3 0 6 0.5 8 2" />
      <path d="M10 3c2-1.5 5-2 8-2v11c-3 0-6 0.5-8 2" />
      <line x1="10" y1="3" x2="10" y2="14" />
    </svg>
  )
}

function MarkdownIcon() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" style={iconStyle} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <line x1="4" y1="6" x2="20" y2="6" />
      <line x1="4" y1="12" x2="20" y2="12" />
      <line x1="4" y1="18" x2="14" y2="18" />
    </svg>
  )
}

function GraphIcon() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" style={iconStyle} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <circle cx="6" cy="6" r="2.5" />
      <circle cx="18" cy="8" r="2.5" />
      <circle cx="10" cy="18" r="2.5" />
      <line x1="8" y1="7.5" x2="15.6" y2="8" />
      <line x1="7" y1="8.3" x2="9.2" y2="15.7" />
    </svg>
  )
}

function GlobeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" style={iconStyle} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <circle cx="12" cy="12" r="9" />
      <ellipse cx="12" cy="12" rx="4" ry="9" />
      <line x1="3" y1="12" x2="21" y2="12" />
    </svg>
  )
}

function DocIcon() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" style={iconStyle} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="8" y1="13" x2="16" y2="13" />
      <line x1="8" y1="17" x2="13" y2="17" />
    </svg>
  )
}

function FolderIcon() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" style={iconStyle} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 7V5a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  )
}

function LinkIcon() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" style={iconStyle} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
    </svg>
  )
}

type FileIconResult = { component: 'pdf' | 'youtube' | 'epub' | 'markdown' | 'graph' | 'globe' | 'doc' | 'folder' | 'link' | 'code' }

function getFileIcon(name: string, isProread: boolean, weblinkType?: string): FileIconResult {
  if (isProread) return { component: 'folder' }
  switch (getFileType(name)) {
    case 'pdf': return { component: 'pdf' }
    case 'epub': return { component: 'epub' }
    case 'html': return { component: 'globe' }
    case 'markdown': return { component: 'markdown' }
    case 'kmap': return { component: 'graph' }
    case 'weblink': return weblinkType === 'youtube' ? { component: 'youtube' } : { component: 'link' }
    default: {
      const ext = name.split('.').pop()?.toLowerCase()
      return ext && CODE_EXTENSIONS.has(ext) ? { component: 'code' } : { component: 'doc' }
    }
  }
}

function FileIcon({ icon }: { icon: FileIconResult }) {
  const glyph = (() => {
    switch (icon.component) {
      case 'pdf': return <PdfIcon />
      case 'youtube': return <YouTubeIcon />
      case 'epub': return <EpubIcon />
      case 'markdown': return <MarkdownIcon />
      case 'graph': return <GraphIcon />
      case 'globe': return <GlobeIcon />
      case 'folder': return <FolderIcon />
      case 'link': return <LinkIcon />
      case 'code': return <CodeIcon />
      default: return <DocIcon />
    }
  })()
  return <span className="text-muted-foreground">{glyph}</span>
}


// Monochrome cloud outline, same visual weight as the file glyphs. Marks a
// file whose content lives only in the cloud drive; opening it downloads it.
function CloudBadge() {
  return (
    <span
      className="ml-auto shrink-0 text-muted-foreground/60"
      title="In cloud — will download when opened"
      aria-label="Cloud-only file"
    >
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
        <path d="M17.5 19a4.5 4.5 0 0 0 0-9 6 6 0 0 0-11.6 1.6A4 4 0 0 0 7 19z" />
      </svg>
    </span>
  )
}

function IndexDot({ status }: { status?: IndexStatus }) {
  if (!status || status === 'none') return null
  if (status === 'indexing') {
    return (
      <span className="ml-auto shrink-0 w-2 h-2 rounded-full bg-yellow-500 animate-pulse" title="Indexing..." />
    )
  }
  return (
    <span className="ml-auto shrink-0 w-1.5 h-1.5 rounded-full bg-green-500" title="Indexed" />
  )
}

// --- Context Menu ---
interface ContextMenuState {
  x: number
  y: number
  node: TreeNode
  /** Show only the four "add something here" actions (the folder + button). */
  createOnly?: boolean
}

function ContextMenu({
  state,
  rootDir,
  onClose,
  onRename,
  onDeleted,
  onNewFolder,
  onNewFile,
  onNewKmap,
  onCreateKmap,
  onAddUrl,
  sortBy,
  onSetSortBy,
  onOpenInNewWindow,
}: {
  state: ContextMenuState
  rootDir: string
  onClose: () => void
  onRename: (node: TreeNode) => void
  onDeleted: (node: TreeNode) => void
  onNewFolder: (parentDir: string) => void
  onNewFile: (parentDir: string) => void
  onNewKmap: (parentDir: string) => void
  onCreateKmap?: (docPath: string) => void
  onAddUrl?: (dirPath: string) => void
  sortBy?: TreeSortBy
  onSetSortBy?: (s: TreeSortBy) => void
  onOpenInNewWindow?: (node: TreeNode) => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)

  // Clamp into the viewport: a menu opened near the bottom (or right) edge
  // would otherwise render partly off-screen.
  const [pos, setPos] = useState({ x: state.x, y: state.y })
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) { setPos({ x: state.x, y: state.y }); return }
    const r = el.getBoundingClientRect()
    const pad = 8
    setPos({
      x: Math.max(pad, Math.min(state.x, window.innerWidth - pad - r.width)),
      y: Math.max(pad, Math.min(state.y, window.innerHeight - pad - r.height)),
    })
  }, [state.x, state.y])

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose()
    }
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [onClose])

  // Determine the parent directory for "New" actions
  const parentDir = state.node.isDirectory
    ? state.node.path
    : state.node.path.substring(0, state.node.path.lastIndexOf('/'))

  const createItems = [
    {
      label: 'New Folder',
      action: () => { onNewFolder(parentDir); onClose() },
    },
    {
      label: 'New File',
      action: () => { onNewFile(parentDir); onClose() },
    },
    {
      label: 'New Knowledge Map',
      action: () => { onNewKmap(parentDir); onClose() },
    },
    ...(onAddUrl
      ? [{
          label: 'Add Web Article / YouTube…',
          action: () => { onAddUrl(parentDir); onClose() },
        }]
      : []),
  ]

  const { pinned, togglePin } = useContext(PinsContext)
  const items = state.createOnly ? createItems : [
    ...(state.node.isDirectory && state.node.path !== rootDir
      ? [
          {
            label: pinned.has(state.node.path) ? 'Unpin Folder' : 'Pin Folder',
            action: () => { togglePin(state.node.path); onClose() },
          },
          { type: 'separator' as const },
        ]
      : []),
    ...(!state.node.isDirectory && onOpenInNewWindow
      ? [
          {
            label: 'Open in New Window',
            action: () => { onOpenInNewWindow(state.node); onClose() },
          },
          { type: 'separator' as const },
        ]
      : []),
    ...createItems,
    ...(!state.node.isDirectory && /\.(pdf|epub)$/i.test(state.node.name) && onCreateKmap
      ? [{
          label: 'Create Knowledge Map from Document',
          action: () => { onCreateKmap(state.node.path); onClose() },
        }]
      : []),
    { type: 'separator' as const },
    {
      label: 'Copy',
      action: async () => {
        if (!state.node.isDirectory) {
          try {
            const content = await window.electronAPI.readTextFile(state.node.path)
            await window.electronAPI.copyToClipboard(content)
          } catch {}
        }
        onClose()
      },
      hidden: state.node.isDirectory,
    },
    { type: 'separator' as const, hidden: state.node.isDirectory },
    {
      label: 'Rename...',
      action: () => { onRename(state.node); onClose() },
    },
    {
      label: 'Move to Trash',
      action: async () => {
        const confirmed = window.confirm(`Move "${state.node.name}" to Trash?`)
        if (!confirmed) { onClose(); return }
        const result = await window.electronAPI.delete(state.node.path)
        if (result.ok) onDeleted(state.node)
        onClose()
      },
    },
    ...(onSetSortBy
      ? [
          { type: 'separator' as const },
          ...(([['name', 'Sort by Name'], ['modified', 'Sort by Date Modified'], ['kind', 'Sort by Kind']] as const).map(([v, label]) => ({
            label: `${sortBy === v ? '✓ ' : '   '}${label}`,
            action: () => { onSetSortBy(v as TreeSortBy); onClose() },
          }))),
        ]
      : []),
    { type: 'separator' as const },
    {
      label: 'Reveal in Finder',
      action: async () => {
        await window.electronAPI.revealInFinder(state.node.path)
        onClose()
      },
    },
    { type: 'separator' as const },
    {
      label: 'Copy Path',
      action: async () => {
        await window.electronAPI.copyToClipboard(state.node.path)
        onClose()
      },
    },
    {
      label: 'Copy Relative Path',
      action: async () => {
        const rel = state.node.path.startsWith(rootDir)
          ? state.node.path.slice(rootDir.length + 1)
          : state.node.path
        await window.electronAPI.copyToClipboard(rel)
        onClose()
      },
    },
  ].filter(item => !('hidden' in item && item.hidden))

  return (
    <div
      ref={menuRef}
      className="fixed z-[99999] min-w-[180px] rounded-md overflow-hidden"
      style={{
        left: pos.x,
        top: pos.y,
        background: 'var(--card)',
        color: 'var(--card-foreground)',
        border: '1px solid var(--border)',
        boxShadow: '0 8px 30px rgba(0,0,0,0.35)',
        padding: '4px 0',
      }}
    >
      {items.map((item, i) =>
        'type' in item && item.type === 'separator' ? (
          <div key={`sep-${i}`} style={{ height: 1, background: 'var(--border)', margin: '4px 0' }} />
        ) : (
          <button
            key={('label' in item ? item.label : '') + i}
            onClick={'action' in item ? item.action : undefined}
            style={{
              width: '100%',
              textAlign: 'left',
              padding: '5px 12px',
              fontSize: 12,
              background: 'transparent',
              color: 'var(--card-foreground)',
              border: 'none',
              cursor: 'pointer',
            }}
            onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--accent)' }}
            onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
          >
            {'label' in item ? item.label : ''}
          </button>
        )
      )}
    </div>
  )
}

// --- Inline Rename Input ---
function InlineRename({
  node,
  onDone,
}: {
  node: TreeNode
  onDone: (newName: string | null) => void
}) {
  const [value, setValue] = useState(node.name)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    // Select filename without extension
    const dotIndex = node.name.lastIndexOf('.')
    if (dotIndex > 0) {
      inputRef.current?.setSelectionRange(0, dotIndex)
    } else {
      inputRef.current?.select()
    }
  }, [node.name])

  const commit = () => {
    const trimmed = value.trim()
    if (trimmed && trimmed !== node.name) {
      onDone(trimmed)
    } else {
      onDone(null)
    }
  }

  return (
    <input
      ref={inputRef}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
        if (e.key === 'Escape') onDone(null)
        e.stopPropagation()
      }}
      className="bg-input text-foreground text-sm px-1 py-0 rounded border border-primary outline-none w-full"
      style={{ minWidth: 0 }}
    />
  )
}

// --- Inline New Item Input (for new folder / new file) ---
function InlineNewItem({
  parentDir,
  placeholder,
  onDone,
}: {
  parentDir: string
  placeholder: string
  onDone: (name: string | null) => void
}) {
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const commit = () => {
    const trimmed = value.trim()
    if (trimmed) {
      onDone(trimmed)
    } else {
      onDone(null)
    }
  }

  return (
    <input
      ref={inputRef}
      value={value}
      placeholder={placeholder}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
        if (e.key === 'Escape') onDone(null)
        e.stopPropagation()
      }}
      className="bg-input text-foreground text-sm px-1 py-0 rounded border border-primary outline-none w-full"
      style={{ minWidth: 0 }}
    />
  )
}

function DirectoryNode({
  node,
  onFileSelect,
  depth,
  indexStatus,
  refreshKey,
  rootDir,
  contextMenu,
  setContextMenu,
  renamingPath,
  setRenamingPath,
  selectedPaths,
  handleItemClick,
  activePath,
  onAddUrl,
  sortBy,
  onSetSortBy,
  dragOverPath,
  setDragOverPath,
  onMoved,
  newItemState,
  setNewItemState,
  onCreateKmap,
}: {
  node: TreeNode
  onFileSelect: (path: string, name: string, opts?: { newTab?: boolean; newWindow?: boolean }) => void
  depth: number
  indexStatus?: Map<string, IndexStatus>
  refreshKey?: number
  rootDir: string
  contextMenu: ContextMenuState | null
  setContextMenu: (state: ContextMenuState | null) => void
  renamingPath: string | null
  setRenamingPath: (path: string | null) => void
  selectedPaths: Set<string>
  handleItemClick: (e: React.MouseEvent, node: TreeNode, isDirectory: boolean) => void
  activePath?: string
  onAddUrl?: (dirPath: string) => void
  sortBy: TreeSortBy
  onSetSortBy?: (s: TreeSortBy) => void
  dragOverPath: string | null
  setDragOverPath: (path: string | null) => void
  onMoved: () => void
  newItemState: { parentDir: string; type: 'folder' | 'file' | 'kmap' } | null
  setNewItemState: (state: { parentDir: string; type: 'folder' | 'file' | 'kmap' } | null) => void
  onCreateKmap?: (docPath: string) => void
}) {
  const [expanded, setExpanded] = useState(depth === 0)
  const [children, setChildren] = useState<TreeNode[]>([])
  const [loaded, setLoaded] = useState(false)
  const [weblinkTypes, setWeblinkTypes] = useState<Record<string, string>>({})

  const isProreadDir = node.name === '.proread' || node.path.includes('/.proread/')

  const loadChildren = useCallback(async () => {
    const entries = await window.electronAPI.readDir(node.path)
    // Show every file — unsupported file types still show up, and error out
    // (rather than silently disappear) when the user tries to open them.
    const filtered = entries as TreeNode[]
    setChildren(filtered)
    setLoaded(true)
    // Read weblink files to determine their type (youtube vs html)
    const weblinks = filtered.filter(e => !e.isDirectory && e.name.endsWith('.weblink'))
    if (weblinks.length > 0) {
      const types: Record<string, string> = {}
      await Promise.all(weblinks.map(async (wl) => {
        try {
          const content = await window.electronAPI.readTextFile(wl.path)
          const data = JSON.parse(content)
          if (data.type) types[wl.path] = data.type
        } catch {}
      }))
      setWeblinkTypes(types)
    }
  }, [node.path, isProreadDir])

  const toggle = useCallback(() => {
    if (!expanded && !loaded) loadChildren()
    setExpanded((prev) => !prev)
  }, [expanded, loaded, loadChildren])

  // Auto-load root
  useEffect(() => {
    if (depth === 0) loadChildren()
  }, [depth, loadChildren])

  // Refresh root when refreshKey changes
  useEffect(() => {
    if (depth === 0 && refreshKey && refreshKey > 0) {
      loadChildren()
    }
  }, [refreshKey, depth, loadChildren])

  // Also reload expanded directories on refreshKey change
  useEffect(() => {
    if (depth > 0 && loaded && expanded && refreshKey && refreshKey > 0) {
      loadChildren()
    }
  }, [refreshKey])

  // Auto-expand when a new item is being created in this directory
  useEffect(() => {
    if (newItemState && newItemState.parentDir === node.path && !expanded) {
      if (!loaded) loadChildren()
      setExpanded(true)
    }
  }, [newItemState])

  const handleContextMenu = (e: React.MouseEvent, targetNode: TreeNode) => {
    e.preventDefault()
    e.stopPropagation()
    setContextMenu({ x: e.clientX, y: e.clientY, node: targetNode })
  }

  const handleRename = async (targetNode: TreeNode, newName: string | null) => {
    setRenamingPath(null)
    if (!newName) return
    // A weblink's extension is what makes it openable — re-attach it when the
    // typed name drops it (renaming a YouTube video shouldn't require knowing
    // about .weblink).
    let finalName = newName
    if (/\.weblink$/i.test(targetNode.name) && !/\.weblink$/i.test(newName)) {
      finalName = `${newName}.weblink`
    }
    const dir = targetNode.path.substring(0, targetNode.path.lastIndexOf('/'))
    const newPath = dir + '/' + finalName
    const result = await window.electronAPI.rename(targetNode.path, newPath)
    if (result.ok) {
      // The viewer and tabs show a weblink's JSON `title`, not its filename —
      // keep it in sync so the rename is visible everywhere.
      if (/\.weblink$/i.test(finalName)) {
        try {
          const data = JSON.parse(await window.electronAPI.readTextFile(newPath))
          data.title = finalName.replace(/\.weblink$/i, '')
          await window.electronAPI.writeTextFile(newPath, JSON.stringify(data, null, 2))
        } catch {}
      }
      loadChildren()
    }
  }

  const handleDeleted = () => {
    loadChildren()
  }

  const handleNewItem = async (name: string | null) => {
    if (!name || !newItemState) {
      setNewItemState(null)
      return
    }
    if (newItemState.type === 'folder') {
      await window.electronAPI.mkdir(newItemState.parentDir + '/' + name)
    } else if (newItemState.type === 'kmap') {
      const base = name.replace(/\.kmap$/i, '')
      const skeleton = {
        id: base.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'map',
        metadata: { name: base },
        nodes: [
          {
            id: 'root',
            title: base,
            type: 'topic',
            data: {
              summary: 'Empty map — ask a question below to have the agent build it out.',
              tags: ['root'],
              color: '#3b82f6',
              placeholder: true,
            },
          },
        ],
        edges: [],
        status: 'complete',
      }
      await window.electronAPI.writeTextFile(
        newItemState.parentDir + '/' + base + '.kmap',
        JSON.stringify(skeleton, null, 2)
      )
    } else {
      await window.electronAPI.writeTextFile(newItemState.parentDir + '/' + name, '')
    }
    setNewItemState(null)
    loadChildren()
    onMoved() // trigger refresh across tree
  }

  // Drag-and-drop handlers for directories (drop targets)
  const handleDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('application/x-tree-paths')) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'move'
    setDragOverPath(node.path)
  }

  const handleDragLeave = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      if (dragOverPath === node.path) setDragOverPath(null)
    }
  }

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setDragOverPath(null)
    const raw = e.dataTransfer.getData('application/x-tree-paths')
    if (!raw) return
    const paths: string[] = JSON.parse(raw)
    const targetDir = node.path

    for (const p of paths) {
      if (targetDir === p || targetDir.startsWith(p + '/')) return
    }

    for (const oldPath of paths) {
      const name = oldPath.split('/').pop()!
      const newPath = targetDir + '/' + name
      if (oldPath !== newPath) {
        const result = await window.electronAPI.rename(oldPath, newPath)
        if (!result.ok) {
          showToast(`Failed to move "${name}"`, result.error || 'unknown error')
          break
        }
      }
    }
    onMoved()
    loadChildren()
  }

  // Drag source handler
  const makeDraggable = (nodePath: string) => ({
    draggable: !renamingPath,
    onDragStart: (e: React.DragEvent) => {
      let pathsToMove: string[]
      if (selectedPaths.has(nodePath)) {
        pathsToMove = Array.from(selectedPaths)
      } else {
        pathsToMove = [nodePath]
      }
      e.dataTransfer.setData('application/x-tree-paths', JSON.stringify(pathsToMove))
      e.dataTransfer.effectAllowed = 'move'
    },
  })

  const showNewItem = newItemState && newItemState.parentDir === node.path
  const { pinned: pinnedSet } = useContext(PinsContext)
  const switchFolder = useContext(SwitchFolderContext)

  return (
    <div>
      <button
        data-tree-path={node.path}
        onClick={(e) => {
          handleItemClick(e, node, true)
          if (!e.metaKey && !e.ctrlKey && !e.shiftKey) toggle()
        }}
        onContextMenu={(e) => handleContextMenu(e, node)}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        {...makeDraggable(node.path)}
        className={`group/row flex items-center gap-1 w-full text-left px-2 py-0.5 text-sm rounded-sm ${
          dragOverPath === node.path
            ? 'ring-2 ring-primary bg-accent'
            : selectedPaths.has(node.path)
            ? 'bg-accent/70'
            : 'hover:bg-accent'
        }`}
        style={{ paddingLeft: depth * 12 + 8 }}
      >
        <span className="text-xs w-4 text-center shrink-0">
          {expanded ? '▾' : '▸'}
        </span>
        {renamingPath === node.path ? (
          <InlineRename node={node} onDone={(newName) => handleRename(node, newName)} />
        ) : (
          <span className={`truncate ${isProreadDir ? 'text-muted-foreground' : ''}`}>{node.name}</span>
        )}
        {depth === 0 && switchFolder && (
          <span
            role="button"
            title="Open or switch folder"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); switchFolder() }}
            className="shrink-0 ml-1 px-0.5 rounded hover:bg-secondary text-muted-foreground hover:text-foreground"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'inline-block', verticalAlign: 'middle' }}>
              <path d="M7 15l5 5 5-5" />
              <path d="M7 9l5-5 5 5" />
            </svg>
          </span>
        )}
        {pinnedSet.has(node.path) && (
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 ml-1 text-muted-foreground">
            <path d="M12 17v5" />
            <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
          </svg>
        )}
        {!isProreadDir && (
          <span
            role="button"
            title="Add to this folder…"
            // The menu closes itself on any outside mousedown; without this,
            // that close ran first and the click below reopened it, so the +
            // could never toggle the menu off.
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              if (contextMenu?.createOnly && contextMenu.node.path === node.path) {
                setContextMenu(null)
                return
              }
              const r = (e.target as HTMLElement).getBoundingClientRect()
              setContextMenu({ x: r.left, y: r.bottom + 4, node, createOnly: true })
            }}
            className={`ml-auto shrink-0 px-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground ${depth === 0 ? '' : 'opacity-0 group-hover/row:opacity-100'}`}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'inline-block', verticalAlign: 'middle' }}>
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </span>
        )}
      </button>
      {expanded && (
        <div>
          {showNewItem && (
            <div
              className="flex items-center gap-1.5 px-2 py-0.5"
              style={{ paddingLeft: (depth + 1) * 12 + 8 }}
            >
              <span className="text-xs shrink-0">{newItemState!.type === 'folder' ? '📁' : newItemState!.type === 'kmap' ? '🞄' : '📄'}</span>
              <InlineNewItem
                parentDir={newItemState!.parentDir}
                placeholder={newItemState!.type === 'folder' ? 'Folder name' : newItemState!.type === 'kmap' ? 'Map name' : 'File name'}
                onDone={handleNewItem}
              />
            </div>
          )}
          {/* Pinned folders (from anywhere in the tree) render in one group
              right under the open folder's name; a pinned direct child is
              skipped from the normal listing below so it doesn't show twice. */}
          {depth === 0 && [...pinnedSet]
            .filter((p) => p.startsWith(rootDir + '/'))
            .sort((a, b) => a.localeCompare(b))
            .map((p) => (
              <DirectoryNode
                key={`pin:${p}`}
                node={{ name: p.split('/').pop() || p, path: p, isDirectory: true }}
                onFileSelect={onFileSelect}
                depth={depth + 1}
                indexStatus={indexStatus}
                refreshKey={refreshKey}
                rootDir={rootDir}
                contextMenu={contextMenu}
                setContextMenu={setContextMenu}
                renamingPath={renamingPath}
                setRenamingPath={setRenamingPath}
                selectedPaths={selectedPaths}
                handleItemClick={handleItemClick}
                activePath={activePath}
                onAddUrl={onAddUrl}
                sortBy={sortBy}
                onSetSortBy={onSetSortBy}
                dragOverPath={dragOverPath}
                setDragOverPath={setDragOverPath}
                onMoved={onMoved}
                newItemState={newItemState}
                onCreateKmap={onCreateKmap}
                setNewItemState={setNewItemState}
              />
            ))}
          {depth === 0 && pinnedSet.size > 0 && (
            <div className="my-1 border-b" style={{ borderColor: 'var(--border)', marginLeft: 8, marginRight: 8 }} />
          )}
          {sortEntries(depth === 0 ? children.filter((c) => !c.isDirectory || !pinnedSet.has(c.path)) : children, sortBy).map((child) =>
            child.isDirectory ? (
              <DirectoryNode
                key={child.path}
                node={child}
                onFileSelect={onFileSelect}
                depth={depth + 1}
                indexStatus={indexStatus}
                refreshKey={refreshKey}
                rootDir={rootDir}
                contextMenu={contextMenu}
                setContextMenu={setContextMenu}
                renamingPath={renamingPath}
                setRenamingPath={setRenamingPath}
                selectedPaths={selectedPaths}
                handleItemClick={handleItemClick}
                activePath={activePath}
                onAddUrl={onAddUrl}
                sortBy={sortBy}
                onSetSortBy={onSetSortBy}
                dragOverPath={dragOverPath}
                setDragOverPath={setDragOverPath}
                onMoved={onMoved}
                newItemState={newItemState}
                onCreateKmap={onCreateKmap}
                setNewItemState={setNewItemState}
              />
            ) : (
              <button
                key={child.path}
                data-tree-path={child.path}
                onClick={(e) => handleItemClick(e, child, false)}
                onAuxClick={(e) => {
                  // Middle-click: open in a new tab (browser convention)
                  if (e.button === 1) { e.preventDefault(); onFileSelect(child.path, child.name, { newTab: true }) }
                }}
                onContextMenu={(e) => handleContextMenu(e, child)}
                {...makeDraggable(child.path)}
                className="flex items-center gap-1.5 w-full text-left px-2 py-0.5 text-sm rounded-sm hover:bg-accent"
                style={{
                  paddingLeft: (depth + 1) * 12 + 8,
                  // Selection and active-file tints blend the theme's primary
                  // into the accent: plain accent is within a hair of the
                  // sidebar color in the light themes and simply invisible.
                  ...(selectedPaths.has(child.path)
                    ? { background: 'color-mix(in srgb, var(--primary) 18%, var(--accent))' }
                    : activePath === child.path
                      ? { background: 'color-mix(in srgb, var(--primary) 11%, var(--accent))' }
                      : {}),
                }}
              >
                <span className="text-xs shrink-0">
                  <FileIcon icon={getFileIcon(child.name, isProreadDir, weblinkTypes[child.path])} />
                </span>
                {renamingPath === child.path ? (
                  <InlineRename node={child} onDone={(newName) => handleRename(child, newName)} />
                ) : (
                  <span className={`truncate ${isProreadDir ? 'text-muted-foreground' : ''}`}>{child.name}</span>
                )}
                {!isProreadDir && (
                  child.cloudOnly && indexStatus?.get(child.path) !== 'indexing' && indexStatus?.get(child.path) !== 'indexed'
                    ? <CloudBadge />
                    : <IndexDot status={indexStatus?.get(child.path)} />
                )}
              </button>
            )
          )}
          {loaded && children.length === 0 && !showNewItem && (
            <div
              className="text-xs text-muted-foreground px-2 py-1 italic"
              style={{ paddingLeft: (depth + 1) * 12 + 8 }}
            >
              No readable files
            </div>
          )}
        </div>
      )}
      {/* Render context menu at top level (depth 0) */}
      {depth === 0 && contextMenu && (
        <ContextMenu
          state={contextMenu}
          rootDir={rootDir}
          onClose={() => setContextMenu(null)}
          onRename={(n) => setRenamingPath(n.path)}
          onDeleted={handleDeleted}
          onNewFolder={(dir) => setNewItemState({ parentDir: dir, type: 'folder' })}
          onNewFile={(dir) => setNewItemState({ parentDir: dir, type: 'file' })}
          onNewKmap={(dir) => setNewItemState({ parentDir: dir, type: 'kmap' })}
          onCreateKmap={onCreateKmap}
          onAddUrl={onAddUrl}
          sortBy={sortBy}
          onSetSortBy={onSetSortBy}
          onOpenInNewWindow={(n) => onFileSelect(n.path, n.name, { newWindow: true })}
        />
      )}
    </div>
  )
}

export function FileTree({ rootDir, onFileSelect, indexStatus, refreshKey, onCreateKmap, activePath, onAddUrl, sortBy = 'name', onSetSortBy, onSwitchFolder }: FileTreeProps) {
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [renamingPath, setRenamingPath] = useState<string | null>(null)
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set())
  const [lastClickedPath, setLastClickedPath] = useState<string | null>(null)
  const [dragOverPath, setDragOverPath] = useState<string | null>(null)
  const [internalRefreshKey, setInternalRefreshKey] = useState(0)
  const [newItemState, setNewItemState] = useState<{ parentDir: string; type: 'folder' | 'file' | 'kmap' } | null>(null)
  const treeRef = useRef<HTMLDivElement>(null)

  const combinedRefreshKey = (refreshKey || 0) + internalRefreshKey

  const handleItemClick = useCallback((e: React.MouseEvent, node: TreeNode, isDirectory: boolean) => {
    const metaKey = e.metaKey || e.ctrlKey

    if (metaKey) {
      // Toggle individual selection
      e.preventDefault()
      setSelectedPaths(prev => {
        const next = new Set(prev)
        if (next.has(node.path)) next.delete(node.path)
        else next.add(node.path)
        return next
      })
      setLastClickedPath(node.path)
    } else if (e.shiftKey && lastClickedPath) {
      // Range selection
      e.preventDefault()
      const container = treeRef.current
      if (!container) return
      const allNodes = Array.from(container.querySelectorAll('[data-tree-path]'))
      const paths = allNodes.map(el => el.getAttribute('data-tree-path')!)
      const startIdx = paths.indexOf(lastClickedPath)
      const endIdx = paths.indexOf(node.path)
      if (startIdx !== -1 && endIdx !== -1) {
        const [lo, hi] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx]
        const rangePaths = paths.slice(lo, hi + 1)
        setSelectedPaths(prev => {
          const next = new Set(prev)
          rangePaths.forEach(p => next.add(p))
          return next
        })
      }
    } else {
      // Normal click
      setSelectedPaths(new Set([node.path]))
      setLastClickedPath(node.path)
      if (!isDirectory) {
        onFileSelect(node.path, node.name)
      }
    }
  }, [lastClickedPath, onFileSelect])

  const onMoved = useCallback(() => {
    setSelectedPaths(new Set())
    setInternalRefreshKey(k => k + 1)
  }, [])

  const rootNode: TreeNode = {
    name: rootDir.split('/').pop() || rootDir,
    path: rootDir,
    isDirectory: true
  }

  const pins = usePins(rootDir)

  return (
    <PinsContext.Provider value={pins}>
    <SwitchFolderContext.Provider value={onSwitchFolder}>
    <div
      className="py-1"
      ref={treeRef}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          setSelectedPaths(new Set())
        }
      }}
    >
      <DirectoryNode
        node={rootNode}
        onFileSelect={onFileSelect}
        depth={0}
        indexStatus={indexStatus}
        refreshKey={combinedRefreshKey}
        rootDir={rootDir}
        contextMenu={contextMenu}
        setContextMenu={setContextMenu}
        renamingPath={renamingPath}
        setRenamingPath={setRenamingPath}
        selectedPaths={selectedPaths}
        handleItemClick={handleItemClick}
        activePath={activePath}
        onAddUrl={onAddUrl}
        sortBy={sortBy}
        onSetSortBy={onSetSortBy}
        dragOverPath={dragOverPath}
        setDragOverPath={setDragOverPath}
        onMoved={onMoved}
        newItemState={newItemState}
        onCreateKmap={onCreateKmap}
        setNewItemState={setNewItemState}
      />
    </div>
    </SwitchFolderContext.Provider>
    </PinsContext.Provider>
  )
}
