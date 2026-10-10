import { useEffect, useRef, useCallback, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import type { ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { getTerminalTheme } from '../lib/terminal-themes'
import '@xterm/xterm/css/xterm.css'

interface TerminalPanelProps {
  cwd?: string
  onWriteRef?: (fn: (text: string) => void) => void
  onFocusRef?: (fn: () => void) => void
  autoLaunchClaude?: boolean
  onCitationClick?: (hash: string, blockId: string) => void
  theme?: ITheme
}

const CITATION_REGEX = /\[cite:([a-f0-9]+):((?:b-[0-9a-f]{10}(?:~\d+)?|(?:pdf|epub|html|youtube)-block-\d+|zoom-original-p-\d+))\]/g

const AGENT_PRESETS = [
  { id: 'claude', label: 'Claude Code (auto)', command: 'claude --permission-mode auto\n' },
  { id: 'codex', label: 'Codex (auto)', command: 'codex -s workspace-write --approve-for-me\n' },
  { id: 'gemini', label: 'Gemini', command: 'gemini\n' },
]

export function TerminalPanel({ cwd, onWriteRef, onFocusRef, autoLaunchClaude = true, onCitationClick, theme }: TerminalPanelProps) {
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

  useEffect(() => { onCitationClickRef.current = onCitationClick }, [onCitationClick])

  // Apply theme changes live — the terminal (and its PTY) is not recreated
  useEffect(() => {
    if (!theme) return
    themeRef.current = theme
    if (termRef.current) termRef.current.options.theme = theme
  }, [theme])

  const write = useCallback((text: string) => {
    window.electronAPI.writePty(text)
  }, [])

  // Expose write function to parent
  useEffect(() => {
    if (onWriteRef) onWriteRef(write)
  }, [onWriteRef, write])

  // Expose focus function to parent
  useEffect(() => {
    if (!onFocusRef) return
    onFocusRef(() => {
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
    })
  }, [onFocusRef])

  useEffect(() => {
    if (!containerRef.current) return
    // Clean up any existing terminal (for hot reload)
    if (termRef.current) {
      termRef.current.dispose()
      termRef.current = null
    }

    const term = new Terminal({
      fontSize: 13,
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
      fitAddon.fit()
      // Focus the terminal so the user can type immediately — but only if
      // nothing else has focus. The terminal starts up on launch and on every
      // folder open; grabbing focus unconditionally stole keystrokes from a
      // palette or editor the user was already typing in (Enter went to the
      // shell instead of running the command).
      const active = document.activeElement
      if (!active || active === document.body) term.focus()
    }, 100)

    termRef.current = term
    fitAddonRef.current = fitAddon

    // Create PTY process
    window.electronAPI.createPty({ cwd })

    // PTY → Terminal
    const removePtyData = window.electronAPI.onPtyData((data) => {
      term.write(data)
    })

    // Terminal → PTY
    term.onData((data) => {
      window.electronAPI.writePty(data)
    })

    // Handle resize
    term.onResize(({ cols, rows }) => {
      window.electronAPI.resizePty(cols, rows)
    })

    // Auto-launch claude after a short delay for shell to initialize
    if (autoLaunchClaude) {
      setTimeout(() => {
        window.electronAPI.writePty('claude\n')
      }, 500)
    }

    // Resize observer
    const observer = new ResizeObserver(() => {
      try { fitAddon.fit() } catch {}
    })
    observer.observe(containerRef.current)

    // Click to focus
    const handleClick = () => term.focus()
    containerRef.current.addEventListener('click', handleClick)

    return () => {
      observer.disconnect()
      removePtyData()
      linkDisposable.dispose()
      term.dispose()
    }
  }, [cwd, autoLaunchClaude])

  const launchPreset = (preset: { id: string; command: string }) => {
    try { localStorage.setItem('proread-last-agent', preset.id) } catch {}
    dismissChooser()
    write(preset.command)
    termRef.current?.focus()
  }

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%', background: theme?.background }}>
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
