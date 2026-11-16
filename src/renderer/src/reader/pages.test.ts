// Turning pages: one page per trackpad gesture, and the Books-on-Mac key map.
import { describe, expect, it } from 'vitest'
import { WheelPager, keyTurn, WHEEL_QUIET_MS } from './pages'

/** Feed a gesture: `n` events of (dx, dy), `gap` ms apart, starting at t0. Returns the turns. */
function gesture(p: WheelPager, n: number, dx: number, dy: number, t0: number, gap = 16): string[] {
  const out: string[] = []
  for (let i = 0; i < n; i++) {
    const t = p.feed(dx, dy, t0 + i * gap)
    if (t) out.push(t)
  }
  return out
}

describe('WheelPager', () => {
  it('a swipe left turns forward exactly once, however long its momentum lasts', () => {
    // 60 events over about a second: a fast swipe with macOS momentum.
    expect(gesture(new WheelPager(), 60, 30, 2, 0)).toEqual(['next'])
  })

  it('a swipe right turns back once', () => {
    expect(gesture(new WheelPager(), 40, -25, 0, 0)).toEqual(['prev'])
  })

  it('scrolling up or down never turns the page, as in Books', () => {
    expect(gesture(new WheelPager(), 60, 0, 30, 0)).toEqual([])
    expect(gesture(new WheelPager(), 60, 0, -30, 0)).toEqual([])
  })

  it('a vertical scroll that drifts sideways does not turn either', () => {
    expect(gesture(new WheelPager(), 60, 4, 30, 0)).toEqual([])
  })

  it('a small nudge does not turn the page', () => {
    expect(gesture(new WheelPager(), 3, 8, 0, 0)).toEqual([])
  })

  it('a second gesture after a pause turns again', () => {
    const p = new WheelPager()
    const first = gesture(p, 20, 30, 0, 0)
    const second = gesture(p, 20, 30, 0, 20 * 16 + WHEEL_QUIET_MS + 50)
    expect([...first, ...second]).toEqual(['next', 'next'])
  })

  it('events that keep coming without a pause are still the same gesture', () => {
    // 200 events 100 ms apart: never quiet long enough for a new gesture.
    expect(gesture(new WheelPager(), 200, 30, 0, 0, 100)).toEqual(['next'])
  })

  it('a mostly sideways swipe turns even with some vertical drift', () => {
    expect(gesture(new WheelPager(), 10, -40, 15, 0)).toEqual(['prev'])
  })

  it('a slow gesture made of small deltas still turns once it travels far enough', () => {
    expect(gesture(new WheelPager(), 30, 3, 0, 0)).toEqual(['next'])
  })
})

describe('keyTurn', () => {
  const k = (key: string, mods: Partial<{ shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean }> = {}) =>
    ({ key, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, ...mods })

  it('Right, Down, Page Down and Space go forward', () => {
    for (const key of ['ArrowRight', 'ArrowDown', 'PageDown', ' ']) expect(keyTurn(k(key), false)).toBe('next')
  })

  it('Left, Up, Page Up and Shift-Space go back', () => {
    for (const key of ['ArrowLeft', 'ArrowUp', 'PageUp']) expect(keyTurn(k(key), false)).toBe('prev')
    expect(keyTurn(k(' ', { shiftKey: true }), false)).toBe('prev')
  })

  it('Option-Right / Option-Left change chapter', () => {
    expect(keyTurn(k('ArrowRight', { altKey: true }), false)).toBe('next-chapter')
    expect(keyTurn(k('ArrowLeft', { altKey: true }), false)).toBe('prev-chapter')
  })

  it('in a right-to-left book Left goes forward and Right goes back; Up / Down do not swap', () => {
    expect(keyTurn(k('ArrowLeft'), true)).toBe('next')
    expect(keyTurn(k('ArrowRight'), true)).toBe('prev')
    expect(keyTurn(k('ArrowLeft', { altKey: true }), true)).toBe('next-chapter')
    expect(keyTurn(k('ArrowDown'), true)).toBe('next')
  })

  it('leaves shortcuts and other keys alone', () => {
    expect(keyTurn(k('ArrowRight', { metaKey: true }), false)).toBeNull()
    expect(keyTurn(k('ArrowLeft', { ctrlKey: true }), false)).toBeNull()
    expect(keyTurn(k('j'), false)).toBeNull()
    expect(keyTurn(k('ArrowUp', { altKey: true }), false)).toBeNull()
  })
})
