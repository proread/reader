import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import type { ITheme } from '@xterm/xterm'

/**
 * A terminal living in a reading-pane tab (id-keyed PTY, one per tab).
 * The component stays mounted while its tab is open — the parent hides it
 * with display:none when another tab is active — so scrollback and the
 * running program (nvim, tmux, an agent) survive tab switches.
 */
export function TerminalTabView({ ptyId, theme, active, fontSize = 13 }: {
  ptyId: number
  theme: ITheme
  active: boolean
  /** View → Zoom with a terminal in focus changes this (shared by all terminals). */
  fontSize?: number
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const fontSizeRef = useRef(fontSize)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)

  useEffect(() => {
    if (!containerRef.current) return
    const term = new Terminal({
      fontSize: fontSizeRef.current,
      fontFamily: 'Menlo, Monaco, "Courier New", monospace',
      theme,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 10000,
      // See TerminalPanel: xterm's default OSC-8 handler opens a blank
      // window that main denies; open the url directly instead.
      linkHandler: {
        activate: (_event, text) => {
          if (/^https?:\/\//i.test(text)) window.open(text)
        },
      },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new Unicode11Addon())
    term.unicode.activeVersion = '11'
    term.loadAddon(new WebLinksAddon((_event, uri) => { window.open(uri) }))
    term.open(containerRef.current)
    termRef.current = term
    fitRef.current = fit

    term.onData((data) => window.electronAPI.ptyTabWrite(ptyId, data))
    term.onResize(({ cols, rows }) => window.electronAPI.ptyTabResize(ptyId, cols, rows))
    const removeData = window.electronAPI.onPtyTabData(({ id, data }) => {
      if (id === ptyId) term.write(data)
    })
    const removeExit = window.electronAPI.onPtyTabExit(({ id, exitCode }) => {
      if (id === ptyId) term.write(`\r\n[process exited with code ${exitCode}]\r\n`)
    })

    const doFit = () => { try { fit.fit() } catch {} }
    doFit()
    const observer = new ResizeObserver(doFit)
    observer.observe(containerRef.current)

    return () => {
      observer.disconnect()
      removeData()
      removeExit()
      term.dispose()
      termRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ptyId])

  useEffect(() => {
    fontSizeRef.current = fontSize
    const term = termRef.current
    if (!term || term.options.fontSize === fontSize) return
    term.options.fontSize = fontSize
    try { fitRef.current?.fit() } catch {}
  }, [fontSize])

  // Theme changes apply live
  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = theme
  }, [theme])

  // Refit + focus when this tab becomes the active one (it was display:none,
  // where the fit observer measured a zero-size box).
  useEffect(() => {
    if (!active) return
    const t = setTimeout(() => {
      try { fitRef.current?.fit() } catch {}
      termRef.current?.focus()
    }, 30)
    return () => clearTimeout(t)
  }, [active])

  return <div ref={containerRef} className="h-full w-full" style={{ background: theme.background }} />
}
