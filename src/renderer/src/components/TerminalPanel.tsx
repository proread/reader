import { useEffect, useLayoutEffect, useRef, useCallback, useState } from 'react'
import { createPortal } from 'react-dom'
import { Terminal } from '@xterm/xterm'
import type { ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { getTerminalTheme } from '../lib/terminal-themes'
import { showToast } from '../lib/toast'
import '@xterm/xterm/css/xterm.css'
import { linkCiteRegex } from '../../../shared/cite'

interface TerminalPanelProps {
  cwd?: string
  /** Typing into "the terminal" (Ask, snips, …) goes to the ACTIVE tab. */
  /** paste: send as a bracketed paste (when the program asked for those), so
   *  an agent CLI can't mistake a following Enter for part of the text. */
  onWriteRef?: (fn: (text: string, opts?: { paste?: boolean }) => void) => void
  onFocusRef?: (fn: () => void) => void
  /** ⌘W with the terminal focused closes the active terminal tab. */
  onCloseTabRef?: (fn: () => void) => void
  autoLaunchClaude?: boolean
  onCitationClick?: (hash: string, blockId: string) => void
  theme?: ITheme
  /** Where the tab strip renders (the panel's header row); inline when absent. */
  tabStripTarget?: HTMLElement | null
  /** View → Zoom with a terminal in focus changes this (shared by all terminals). */
  fontSize?: number
}

interface PanelTab {
  ptyId: number
  num: number // stable label number ("Shell 2") until the program sets a title
  title: string
}

const CITATION_REGEX = linkCiteRegex()

const AGENT_PRESETS = [
  { id: 'claude', label: 'Claude Code (auto)', command: 'claude --permission-mode auto\n' },
  // --approve-for-me implies the workspace-write sandbox; since codex 0.169 it
  // refuses to be combined with an explicit -s.
  { id: 'codex', label: 'Codex (auto)', command: 'codex --approve-for-me\n' },
  { id: 'gemini', label: 'Gemini', command: 'gemini\n' },
]

/**
 * The terminal panel: Ghostty/iTerm-style tabs, each its own shell (an
 * id-keyed PTY owned by this window). Inactive tabs stay mounted, hidden, so
 * agents, tmux and scrollback survive switching. With the terminal focused:
 * ⌘T new tab, ⌘W close tab (routed here by the app), ⌘⇧[ / ⌘⇧] switch.
 */
export function TerminalPanel({ cwd, onWriteRef, onFocusRef, onCloseTabRef, autoLaunchClaude = false, onCitationClick, theme, tabStripTarget, fontSize = 13 }: TerminalPanelProps) {
  const [tabs, setTabs] = useState<PanelTab[]>([])
  const [active, setActive] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const tabsRef = useRef<PanelTab[]>([])
  const activeRef = useRef(0)
  const nextNum = useRef(1)
  // Set when a tab is created by the user (⌘T / +): it takes focus on mount.
  const focusOnMount = useRef<number | null>(null)
  const focusFns = useRef(new Map<number, () => void>())
  const pasteFns = useRef(new Map<number, (text: string) => void>())
  // Refs mirror state synchronously so callbacks fired in quick succession
  // (⌘T then typing, a tab closing while another opens) see the latest.
  const commit = useCallback((next: PanelTab[], nextActive: number) => {
    tabsRef.current = next
    activeRef.current = nextActive
    setTabs(next)
    setActive(nextActive)
  }, [])

  const spawn = useCallback(async (): Promise<PanelTab | null> => {
    const { id, error: err } = await window.electronAPI.ptyTabCreate({ cwd })
    if (id < 0) { setError(err || 'Terminal unavailable'); return null }
    setError(null)
    return { ptyId: id, num: nextNum.current++, title: '' }
  }, [cwd])

  // A folder switch starts the panel over: fresh shell in the new folder.
  useEffect(() => {
    let cancelled = false
    nextNum.current = 1
    void spawn().then((tab) => {
      if (!tab) return
      if (cancelled) { window.electronAPI.ptyTabKill(tab.ptyId); return }
      commit([tab], 0)
    })
    return () => {
      cancelled = true
      for (const t of tabsRef.current) window.electronAPI.ptyTabKill(t.ptyId)
      commit([], 0)
    }
  }, [spawn, commit])

  const newTab = useCallback(async () => {
    const tab = await spawn()
    if (!tab) return
    focusOnMount.current = tab.ptyId
    const next = [...tabsRef.current, tab]
    commit(next, next.length - 1)
  }, [spawn, commit])

  // Remove a tab whose shell is gone (closed, or exited on its own). The panel
  // always keeps one terminal: closing the last tab starts a fresh shell.
  const removeTab = useCallback((ptyId: number) => {
    const prev = tabsRef.current
    const i = prev.findIndex((t) => t.ptyId === ptyId)
    if (i < 0) return
    const next = prev.filter((_, j) => j !== i)
    const a = activeRef.current
    const na = Math.max(0, i < a ? a - 1 : i === a ? Math.min(i, next.length - 1) : a)
    if (i === a && next.length) focusOnMount.current = next[na].ptyId
    commit(next, na)
    if (next.length === 0) void newTab()
  }, [newTab, commit])

  const closeTab = useCallback((i: number) => {
    const t = tabsRef.current[i]
    if (!t) return
    window.electronAPI.ptyTabKill(t.ptyId)
    removeTab(t.ptyId)
  }, [removeTab])

  const cycle = useCallback((delta: number) => {
    const n = tabsRef.current.length
    if (n < 2) return
    const next = (activeRef.current + delta + n) % n
    focusOnMount.current = tabsRef.current[next].ptyId
    commit(tabsRef.current, next)
  }, [commit])

  const jump = useCallback((n: number) => {
    const tabs = tabsRef.current
    const i = n === 9 ? tabs.length - 1 : n - 1
    if (i < 0 || i >= tabs.length || i === activeRef.current) return
    focusOnMount.current = tabs[i].ptyId
    commit(tabs, i)
  }, [commit])

  // A shell that exits (`exit`, ^D) closes its tab, as in Ghostty.
  useEffect(() => window.electronAPI.onPtyTabExit(({ id }) => {
    if (tabsRef.current.some((t) => t.ptyId === id)) removeTab(id)
  }), [removeTab])

  // Parent hooks: write/focus target the active tab; ⌘W closes it.
  useEffect(() => {
    // Everything the app types for you (Ask, Explain, concept-map questions,
    // popouts) comes through here, and it carries text from documents and web
    // pages. So: control characters never reach the terminal (no smuggled
    // Enter, ^C or escape sequence), and nothing is typed while a plain shell
    // is in the foreground, where the text would run as a command.
    let refusedAt = 0
    onWriteRef?.(async (text: string, opts?: { paste?: boolean }) => {
      const t = tabsRef.current[activeRef.current]
      if (!t) return
      if (await window.electronAPI.ptyTabShellInForeground(t.ptyId)) {
        if (Date.now() - refusedAt > 2000) {
          refusedAt = Date.now()
          showToast('Start an agent first', 'Choose Claude Code, Codex or Gemini in the terminal, then try again.')
        }
        return
      }
      const clean = text === '\r' ? text : text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
      const paste = opts?.paste ? pasteFns.current.get(t.ptyId) : undefined
      if (paste) return paste(clean)
      window.electronAPI.ptyTabWrite(t.ptyId, clean)
    })
  }, [onWriteRef])
  useEffect(() => {
    onFocusRef?.(() => {
      const t = tabsRef.current[activeRef.current]
      if (t) focusFns.current.get(t.ptyId)?.()
    })
  }, [onFocusRef])
  useEffect(() => {
    onCloseTabRef?.(() => closeTab(activeRef.current))
  }, [onCloseTabRef, closeTab])

  const setTitle = useCallback((ptyId: number, title: string) => {
    const next = tabsRef.current.map((t) => (t.ptyId === ptyId ? { ...t, title } : t))
    commit(next, activeRef.current)
  }, [commit])

  const strip = (
    <div className="no-drag flex items-center gap-0.5 min-w-0 overflow-hidden" data-testid="terminal-tabs">
      {tabs.map((t, i) => (
        <div
          key={t.ptyId}
          onClick={() => { focusOnMount.current = t.ptyId; commit(tabsRef.current, i) }}
          title={`${t.title || `Shell ${t.num}`} — ⌘1–9 or ⌘⇧[ / ⌘⇧] to switch`}
          data-testid="terminal-tab"
          data-active={i === active ? 'true' : 'false'}
          className={`group flex items-center gap-1 pl-2 pr-0.5 h-[20px] rounded text-[11px] cursor-default min-w-0 max-w-[140px] ${
            i === active ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <span className="truncate">{t.title || `Shell ${t.num}`}</span>
          <button
            onClick={(e) => { e.stopPropagation(); closeTab(i) }}
            className={`p-0.5 rounded hover:bg-background shrink-0 ${i === active ? '' : 'opacity-0 group-hover:opacity-100'}`}
            title={i === active ? 'Close terminal tab (⌘W)' : 'Close terminal tab'}
          >
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      ))}
      <button
        onClick={() => void newTab()}
        className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors shrink-0"
        title="New terminal tab (⌘T in the terminal)"
        data-testid="terminal-new-tab"
      >
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
      </button>
    </div>
  )

  return (
    <div data-terminal-panel style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: theme?.background }}>
      {tabStripTarget ? createPortal(strip, tabStripTarget) : (
        <div className="shrink-0 px-2 py-1" style={{ background: 'var(--sidebar)' }}>{strip}</div>
      )}
      <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
        {error && tabs.length === 0 && (
          <div className="p-4 text-xs" style={{ color: 'var(--muted-foreground)' }}>Terminal unavailable: {error}</div>
        )}
        {tabs.map((t, i) => (
          <PanelTerminal
            key={t.ptyId}
            ptyId={t.ptyId}
            active={i === active}
            theme={theme}
            fontSize={fontSize}
            autoLaunchClaude={autoLaunchClaude && t.num === 1}
            onCitationClick={onCitationClick}
            registerFocus={(fn) => { focusFns.current.set(t.ptyId, fn) }}
            registerPaste={(fn) => { pasteFns.current.set(t.ptyId, fn) }}
            takeFocus={() => {
              if (focusOnMount.current !== t.ptyId) return false
              focusOnMount.current = null
              return true
            }}
            onTitle={(title) => setTitle(t.ptyId, title)}
            onNewTab={() => void newTab()}
            onCycle={cycle}
            onJump={jump}
          />
        ))}
      </div>
    </div>
  )
}

/** One terminal tab of the panel: an xterm on the tab's own PTY. */
function PanelTerminal({ ptyId, active, theme, fontSize, autoLaunchClaude, onCitationClick, registerFocus, registerPaste, takeFocus, onTitle, onNewTab, onCycle, onJump }: {
  ptyId: number
  active: boolean
  theme?: ITheme
  fontSize: number
  autoLaunchClaude: boolean
  onCitationClick?: (hash: string, blockId: string) => void
  registerFocus: (fn: () => void) => void
  registerPaste: (fn: (text: string) => void) => void
  takeFocus: () => boolean
  onTitle: (title: string) => void
  onNewTab: () => void
  onCycle: (delta: number) => void
  onJump: (n: number) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  // Agent chooser: agent features route through this terminal, so nudge the
  // user to start an agent (or dismiss and drive the shell manually).
  const [chooserVisible, setChooserVisible] = useState(true)
  const chooserVisibleRef = useRef(true)
  const dismissChooser = useCallback(() => {
    chooserVisibleRef.current = false
    setChooserVisible(false)
  }, [])
  const [lastAgent] = useState<string | null>(() => {
    try { return localStorage.getItem('proread-last-agent') } catch { return null }
  })
  const termRef = useRef<Terminal | null>(null)
  const fitAddonRef = useRef<FitAddon | null>(null)
  const onCitationClickRef = useRef(onCitationClick)
  const themeRef = useRef<ITheme>(theme ?? getTerminalTheme('claude').theme)
  const fontSizeRef = useRef(fontSize)
  // Latest callbacks for the key handler / title listener (set up once).
  const cbRef = useRef({ onTitle, onNewTab, onCycle, onJump })
  cbRef.current = { onTitle, onNewTab, onCycle, onJump }

  useEffect(() => { onCitationClickRef.current = onCitationClick }, [onCitationClick])

  // Apply theme changes live — the terminal (and its PTY) is not recreated
  useEffect(() => {
    if (!theme) return
    themeRef.current = theme
    if (termRef.current) termRef.current.options.theme = theme
  }, [theme])

  useEffect(() => {
    fontSizeRef.current = fontSize
    const term = termRef.current
    if (!term || term.options.fontSize === fontSize) return
    term.options.fontSize = fontSize
    try { fitAddonRef.current?.fit() } catch {}
  }, [fontSize])

  const focus = useCallback(() => {
    const term = termRef.current
    if (!term) return
    term.focus()
    // xterm's helper textarea is what actually receives keystrokes; focus it
    // explicitly as a fallback in case term.focus() didn't take.
    const ta = containerRef.current?.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement | null
    ta?.focus()
    // Re-focus on the next frame to defeat any focus theft from PTY echo.
    requestAnimationFrame(() => {
      term.focus()
      ta?.focus()
    })
  }, [])
  useEffect(() => { registerFocus(focus) })
  // xterm's paste() wraps the text in bracketed-paste markers when the
  // running program turned that mode on (Claude Code and Codex do).
  useEffect(() => { registerPaste((text) => termRef.current?.paste(text)) })

  useEffect(() => {
    if (!containerRef.current) return
    const term = new Terminal({
      fontSize: fontSizeRef.current,
      fontFamily: 'Menlo, Monaco, "Courier New", monospace',
      theme: themeRef.current,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 10000,
      // OSC-8 hyperlinks (Claude Code emits them). xterm's DEFAULT handler
      // shows a scary confirm and then does window.open() with NO url before
      // assigning location — main's window-open handler denies that blank
      // popup, so links silently went nowhere. Open the url directly instead;
      // main routes it to the system browser.
      linkHandler: {
        activate: (_event, text) => {
          if (/^https?:\/\//i.test(text)) window.open(text)
        },
      },
    })

    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    // Correct emoji/CJK/powerline widths — needed for tmux and TUI apps
    term.loadAddon(new Unicode11Addon())
    term.unicode.activeVersion = '11'
    // Plain URLs become clickable — window.open(url) is routed to the system
    // browser by main's setWindowOpenHandler (the addon's default handler opens
    // a blank window first, which main denies)
    term.loadAddon(new WebLinksAddon((_event, uri) => { window.open(uri) }))
    // Use xterm's default DOM renderer. The WebGL renderer is faster but its
    // glyph texture-atlas has a known corruption bug that drew em-dashes (—) as
    // underscores; the DOM renderer draws real font glyphs, so it renders
    // correctly. This terminal isn't throughput-critical, so DOM is the right call.
    term.open(containerRef.current)

    // Terminal-tab keys (Ghostty/iTerm). Handled here so they apply only with
    // this terminal focused; stopPropagation keeps the app's own ⌘T (new
    // reading tab) from also firing.
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown' || !e.metaKey || e.ctrlKey || e.altKey) return true
      let handled = false
      if (!e.shiftKey && e.key.toLowerCase() === 't') { cbRef.current.onNewTab(); handled = true }
      else if (e.shiftKey && e.code === 'BracketRight') { cbRef.current.onCycle(1); handled = true }
      else if (e.shiftKey && e.code === 'BracketLeft') { cbRef.current.onCycle(-1); handled = true }
      // ⌘1–⌘8: the Nth terminal tab, ⌘9: the last (the reading tabs' keys too,
      // which is why they stop here while the terminal has focus)
      else if (!e.shiftKey && /^Digit[1-9]$/.test(e.code)) { cbRef.current.onJump(Number(e.code.slice(5))); handled = true }
      if (!handled) return true
      e.preventDefault()
      e.stopPropagation()
      return false
    })
    term.onTitleChange((title) => cbRef.current.onTitle(title.trim()))

    // Typing in the terminal = manual choice; hide the agent chooser
    term.onData(() => {
      if (chooserVisibleRef.current) {
        chooserVisibleRef.current = false
        setChooserVisible(false)
      }
    })

    // Register citation link provider — makes [cite:HASH:BLOCK_ID] clickable
    const linkDisposable = term.registerLinkProvider({
      provideLinks(lineNumber: number, callback: (links: any[] | undefined) => void) {
        const line = term.buffer.active.getLine(lineNumber - 1)
        if (!line) { callback(undefined); return }
        const text = line.translateToString()
        const links: any[] = []
        CITATION_REGEX.lastIndex = 0
        let match: RegExpExecArray | null
        while ((match = CITATION_REGEX.exec(text)) !== null) {
          const hash = match[1]
          const blockId = match[2]
          links.push({
            range: {
              start: { x: match.index + 1, y: lineNumber },
              end: { x: match.index + match[0].length, y: lineNumber },
            },
            text: match[0],
            decorations: { pointerCursor: true, underline: true },
            activate: () => onCitationClickRef.current?.(hash, blockId),
          })
        }
        callback(links.length > 0 ? links : undefined)
      }
    })

    // Fit after a brief delay to ensure container is sized
    setTimeout(() => {
      try { fitAddon.fit() } catch {}
      // A tab the user just opened takes focus. Otherwise (startup, folder
      // open) only if nothing else has focus: grabbing it unconditionally
      // stole keystrokes from a palette or editor the user was typing in.
      const activeEl = document.activeElement
      if (takeFocus() || !activeEl || activeEl === document.body) focus()
    }, 100)

    termRef.current = term
    fitAddonRef.current = fitAddon

    // PTY ↔ Terminal
    const removeData = window.electronAPI.onPtyTabData(({ id, data }) => {
      if (id === ptyId) term.write(data)
    })
    term.onData((data) => window.electronAPI.ptyTabWrite(ptyId, data))
    term.onResize(({ cols, rows }) => window.electronAPI.ptyTabResize(ptyId, cols, rows))

    // Auto-launch claude after a short delay for shell to initialize
    if (autoLaunchClaude) {
      setTimeout(() => window.electronAPI.ptyTabWrite(ptyId, 'claude\n'), 500)
    }

    // Resize observer
    const observer = new ResizeObserver(() => {
      try { fitAddon.fit() } catch {}
    })
    observer.observe(containerRef.current)

    // Click to focus
    const el = containerRef.current
    const handleClick = () => term.focus()
    el.addEventListener('click', handleClick)

    return () => {
      observer.disconnect()
      el.removeEventListener('click', handleClick)
      removeData()
      linkDisposable.dispose()
      term.dispose()
      termRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ptyId])

  // Refit (it was display:none, where the observer measured a zero-size box)
  // and, when switched to by the user, focus.
  // Focus synchronously, in the same commit that shows this tab: the tab
  // being hidden just dropped focus to <body>, and a key pressed in between
  // (a quick second ⌘⇧]) would otherwise go nowhere.
  useLayoutEffect(() => {
    if (!active) return
    // On first mount the terminal doesn't exist yet; the mount effect claims
    // the focus instead.
    if (termRef.current && takeFocus()) focus()
    const t = setTimeout(() => {
      try { fitAddonRef.current?.fit() } catch {}
    }, 30)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  const launchPreset = (preset: { id: string; command: string }) => {
    try { localStorage.setItem('proread-last-agent', preset.id) } catch {}
    dismissChooser()
    window.electronAPI.ptyTabWrite(ptyId, preset.command)
    termRef.current?.focus()
  }

  return (
    <div style={{ position: 'absolute', inset: 0, display: active ? 'block' : 'none', background: theme?.background }}>
      {chooserVisible && (
        <div
          className="absolute inset-x-0 bottom-0 z-10 px-4 py-4"
          style={{ pointerEvents: 'none' }}
        >
          <div
            className="rounded-lg px-4 py-3 mx-auto max-w-[420px]"
            style={{
              background: 'var(--card)',
              color: 'var(--card-foreground)',
              border: '1px solid var(--border)',
              boxShadow: '0 8px 30px rgba(0,0,0,0.35)',
              pointerEvents: 'auto',
            }}
          >
            <div className="text-xs font-medium mb-1">Start your agent</div>
            <div className="text-[11px] mb-2.5" style={{ color: 'var(--muted-foreground)' }}>
              Asking from documents and maps, summaries, and map building all run through an
              agent in this terminal.
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {AGENT_PRESETS.map((p) => (
                <button
                  key={p.id}
                  onClick={() => launchPreset(p)}
                  className="px-2.5 py-1 text-[11px] rounded-md transition-colors hover:opacity-90"
                  style={{
                    background: 'var(--secondary)',
                    color: 'var(--secondary-foreground)',
                    border: 'none',
                    cursor: 'pointer',
                  }}
                >
                  {p.label}{lastAgent === p.id ? ' ·' : ''}
                </button>
              ))}
              <button
                onClick={() => { dismissChooser(); termRef.current?.focus() }}
                className="px-2 py-1 text-[11px] transition-colors"
                style={{ background: 'transparent', border: 'none', color: 'var(--muted-foreground)', cursor: 'pointer' }}
              >
                I&apos;ll type my own
              </button>
            </div>
          </div>
        </div>
      )}
      <div
        ref={containerRef}
        style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
      />
    </div>
  )
}
