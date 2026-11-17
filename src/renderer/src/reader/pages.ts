/**
 * Turning pages, the way Books on the Mac does it.
 *
 * A book is read a page (or, in a wide window, two pages) at a time. Pages
 * turn with the arrow keys, Page Up / Page Down and Space, with a two-finger
 * swipe on the trackpad, or by clicking the arrow that appears at either
 * margin. Option-Left / Option-Right go to the previous / next chapter.
 *
 * As in Books, only a sideways swipe turns the page. Scrolling up or down
 * does nothing: there is no vertical scrolling in a paged book.
 */

export type Turn = 'next' | 'prev'

/** How far a gesture has to travel, in wheel delta pixels, before it turns. */
export const WHEEL_THRESHOLD = 50
/** Quiet time after which a new gesture can turn another page. */
export const WHEEL_QUIET_MS = 260

/**
 * One page per gesture from a stream of wheel events.
 *
 * macOS keeps sending wheel events for up to a second of momentum after the
 * fingers lift, so counting events (or distance) would flip several pages per
 * swipe. Instead: add up the sideways movement until it passes the
 * threshold, turn once, then ignore everything until the events stop for a
 * moment. A gesture that is mostly vertical never turns.
 */
export class WheelPager {
  #sumX = 0
  #sumY = 0
  #last = -Infinity
  #spent = false

  /**
   * Feed one wheel event (deltas as the browser reports them; positive is
   * right / down). Returns the page turn it completes, if any.
   */
  feed(dx: number, dy: number, now: number): Turn | null {
    if (now - this.#last > WHEEL_QUIET_MS) {
      // A new gesture.
      this.#sumX = 0
      this.#sumY = 0
      this.#spent = false
    }
    this.#last = now
    if (this.#spent) return null
    this.#sumX += dx
    this.#sumY += dy
    // Sideways only, and only when the gesture is more sideways than vertical
    // (a vertical scroll always drifts a little to one side).
    if (Math.abs(this.#sumX) < WHEEL_THRESHOLD || Math.abs(this.#sumX) <= Math.abs(this.#sumY)) return null
    this.#spent = true
    return this.#sumX > 0 ? 'next' : 'prev'
  }
}

/**
 * What a key press does to the page, or null if it isn't a page key.
 * In a right-to-left book the left and right arrows swap, as on paper.
 */
export function keyTurn(
  e: { key: string; shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean },
  rtl: boolean
): Turn | 'next-chapter' | 'prev-chapter' | null {
  if (e.metaKey || e.ctrlKey) return null
  const flip = (t: Turn): Turn => (rtl ? (t === 'next' ? 'prev' : 'next') : t)
  if (e.altKey) {
    if (e.key === 'ArrowRight') return flip('next') === 'next' ? 'next-chapter' : 'prev-chapter'
    if (e.key === 'ArrowLeft') return flip('prev') === 'prev' ? 'prev-chapter' : 'next-chapter'
    return null
  }
  switch (e.key) {
    case 'ArrowRight': return flip('next')
    case 'ArrowLeft': return flip('prev')
    case 'ArrowDown':
    case 'PageDown': return 'next'
    case 'ArrowUp':
    case 'PageUp': return 'prev'
    case ' ': return e.shiftKey ? 'prev' : 'next'
    default: return null
  }
}
