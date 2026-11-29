/**
 * ⌘+ / ⌘− / ⌘0 zoom whatever has focus (View → Zoom In / Zoom Out / Actual Size):
 *
 * - the terminal → its font size (as in Terminal, iTerm and Ghostty)
 * - a book → its text size (as in Books)
 * - a PDF → the PDF's zoom (as in Preview)
 * - anything else in a reading pane (markdown, code, articles) → that pane
 *
 * Focus anywhere else (the file tree, nothing) counts as the active reading
 * pane: that is what the reader is looking at. The whole app has its own zoom
 * on ⌥⌘+ / ⌥⌘− / ⌥⌘0 (main process).
 *
 * Viewers that zoom themselves mark their root with `data-zoom-target` and
 * listen for ZOOM_EVENT on it; calling preventDefault() says "handled".
 */
import { useEffect, type RefObject } from 'react'

export type ZoomDir = -1 | 0 | 1
export const ZOOM_EVENT = 'proread:zoom'

/** Handle ZOOM_EVENT on a viewer's root (which must carry data-zoom-target). */
export function useZoomTarget(ref: RefObject<HTMLElement | null>, onZoom: (dir: ZoomDir) => void): void {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const handler = (e: Event): void => {
      e.preventDefault()
      onZoom((e as CustomEvent<ZoomDir>).detail)
    }
    el.addEventListener(ZOOM_EVENT, handler)
    return () => el.removeEventListener(ZOOM_EVENT, handler)
  }, [ref, onZoom])
}

/** Ask the viewer inside `container` to zoom. False if none handled it. */
export function zoomViewerIn(container: Element | null, dir: ZoomDir): boolean {
  const target = container?.querySelector('[data-zoom-target]')
  if (!target) return false
  const ev = new CustomEvent<ZoomDir>(ZOOM_EVENT, { detail: dir, cancelable: true })
  target.dispatchEvent(ev)
  return ev.defaultPrevented
}

/** Reading-pane zoom steps, as in Chrome. */
export const READING_ZOOM_STEPS = [0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]

export function stepReadingZoom(current: number, dir: ZoomDir): number {
  if (dir === 0) return 1
  const steps = READING_ZOOM_STEPS
  if (dir > 0) return steps.find((s) => s > current + 1e-6) ?? steps[steps.length - 1]
  return [...steps].reverse().find((s) => s < current - 1e-6) ?? steps[0]
}

export const TERMINAL_FONT_DEFAULT = 13
export function stepTerminalFont(current: number, dir: ZoomDir): number {
  if (dir === 0) return TERMINAL_FONT_DEFAULT
  return Math.max(8, Math.min(32, current + dir))
}
