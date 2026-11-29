import { describe, it, expect } from 'vitest'
import { validateReaderMessage, cleanText, isForwardableKey, safeExternalUrl, cleanPrefs, cssColor, rateLimiter, cleanPaintItems, CHANNEL } from './bridge'

const msg = (o: Record<string, unknown>) => ({ channel: CHANNEL, ...o })
const locator = { docHash: '0123456789abcdef', quote: { exact: 'a passage' } }

describe('reader → app messages are untrusted', () => {
  it('drops anything without the channel, a known type, or a valid shape', () => {
    for (const bad of [null, 'x', 42, {}, { type: 'ready' }, msg({}), msg({ type: 'nope' }), msg({ type: 'relocate' }), msg({ type: 'relocate', info: {} }), msg({ type: 'relocate', info: { locator: { docHash: 1 } } })]) {
      expect(validateReaderMessage(bad)).toBeNull()
    }
  })

  it('passes known fields only, cleaned and bounded', () => {
    const out = validateReaderMessage(msg({
      type: 'ready', title: 'T\u0000itle\nwith\tcontrols', author: 'A'.repeat(5000), language: 'en', fixedLayout: 'yes', sectionCount: 1e12, evil: '<script>',
      toc: [{ label: 'One\r\n', href: 'a.xhtml', onclick: 'x', children: [{ label: 2, href: {} }] }, 'junk', null],
    }))!
    expect(out).toEqual({
      type: 'ready', title: 'T itle with controls', author: 'A'.repeat(500), language: 'en', fixedLayout: false, rtl: false, sectionCount: 100000,
      toc: [{ label: 'One ', href: 'a.xhtml', children: [{ label: '', href: '' }] }],
    })
  })

  it('bounds a hostile TOC in size and depth', () => {
    const deep: Record<string, unknown> = { label: 'x', href: 'x' }
    let cur = deep
    for (let i = 0; i < 50; i++) { cur.children = [{ label: 'x', href: 'x' }]; cur = (cur.children as Record<string, unknown>[])[0] }
    const wide = Array.from({ length: 20000 }, () => ({ label: 'x', href: 'x' }))
    const a = validateReaderMessage(msg({ type: 'ready', toc: [deep] }))!
    let depth = 0
    for (let n = (a as { toc: { children?: unknown[] }[] }).toc[0]; n; n = (n.children?.[0] as typeof n)) depth++
    expect(depth).toBeLessThanOrEqual(13)
    const b = validateReaderMessage(msg({ type: 'ready', toc: wide }))!
    expect((b as { toc: unknown[] }).toc.length).toBe(5000)
  })

  it('cleans a relocate locator: no control characters can reach the terminal', () => {
    const out = validateReaderMessage(msg({
      type: 'relocate',
      info: { locator: { ...locator, quote: { exact: 'x\nrm -rf ~\r', prefix: 'p\u001b[2J' }, href: 'ch.xhtml', cfi: 'epubcfi(/6/2)' }, fraction: 7, tocLabel: 'Ch\n1', tocHref: 'ch.xhtml', sectionIndex: -3, sectionCount: 9, jump: 1 },
    }))!
    expect(out).toEqual({
      type: 'relocate',
      info: { locator: { docHash: locator.docHash, quote: { exact: 'x rm -rf ~ ', prefix: 'p [2J' }, href: 'ch.xhtml', cfi: 'epubcfi(/6/2)' }, fraction: 1, tocLabel: 'Ch 1', tocHref: 'ch.xhtml', sectionIndex: 0, sectionCount: 9, jump: false },
    })
  })

  it('forwards only allowlisted keys', () => {
    const key = (k: string, mods: Record<string, boolean> = {}) => validateReaderMessage(msg({ type: 'key', key: k, ...mods }))
    expect(key('j')).toEqual({ type: 'key', key: 'j', meta: false, ctrl: false, shift: false, alt: false })
    expect(key('k', { meta: true })).toMatchObject({ key: 'k', meta: true })
    expect(key('Escape')).not.toBeNull()
    for (const k of ['Enter', 'x', 'q', ' ', 'Backspace', 'F5', 'r']) expect(key(k), k).toBeNull()
    expect(key('r', { meta: true })).toBeNull() // reload
    expect(key('q', { meta: true })).toBeNull() // quit
    expect(key('Enter', { meta: true })).toBeNull()
    expect(key('a'.repeat(40))).toBeNull()
    expect(isForwardableKey('=', true, false)).toBe(true)
    expect(isForwardableKey('9', true, false)).toBe(true) // ⌘1–9 switch tabs
  })

  it('offers only http(s) and mailto links to the app', () => {
    const ext = (url: unknown) => validateReaderMessage(msg({ type: 'open-external', url }))
    expect(ext('https://example.com/a b')).toEqual({ type: 'open-external', url: 'https://example.com/a%20b' })
    expect(ext('mailto:a@b.c')).not.toBeNull()
    for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'proread-file://local/x', 'data:text/html,x', 'vbscript:x', 'not a url', '', 7, 'https://' + 'a'.repeat(3000)]) {
      expect(ext(bad), String(bad).slice(0, 30)).toBeNull()
    }
    expect(safeExternalUrl(' JAVASCRIPT:alert(1)')).toBeNull()
  })

  it('cleanText strips C0/C1 controls and line separators', () => {
    expect(cleanText('a\u0000b\u001fc\u007fd\u0085e\u2028f\u2029g\nh')).toBe('a b c d e f g h')
    expect(cleanText(12)).toBe('')
    expect(cleanText('x'.repeat(10), 4)).toBe('xxxx')
  })

  it('rate limiter cuts off a flood', () => {
    const ok = rateLimiter(5, 10_000)
    expect(Array.from({ length: 8 }, ok)).toEqual([true, true, true, true, true, false, false, false])
  })
})

describe('highlight messages', () => {
  const rect = { x: 10, y: 20, width: 100, height: 18 }

  it('accepts a selection with a locator and a finite rect', () => {
    expect(validateReaderMessage(msg({ type: 'selection', locator, rect, extra: 1 }))).toEqual({ type: 'selection', locator, rect })
  })

  it('drops a selection with no anchorable text or a bad rect', () => {
    expect(validateReaderMessage(msg({ type: 'selection', locator: { ...locator, quote: { exact: ' — … ' } }, rect }))).toBeNull()
    expect(validateReaderMessage(msg({ type: 'selection', locator, rect: { ...rect, x: 'NaN' } }))).toBeNull()
    expect(validateReaderMessage(msg({ type: 'selection', locator, rect: { ...rect, width: Infinity } }))).toBeNull()
    expect(validateReaderMessage(msg({ type: 'selection', rect }))).toBeNull()
  })

  it('clamps a rect so a hostile book cannot place app UI far off screen', () => {
    const out = validateReaderMessage(msg({ type: 'selection', locator, rect: { x: 1e12, y: -1e12, width: 5, height: 5 } }))
    expect(out).toMatchObject({ rect: { x: 1e5, y: -1e5 } })
  })

  it('an annotation click must name a well-formed id', () => {
    expect(validateReaderMessage(msg({ type: 'annotation-click', id: 'ab12cd', rect }))).toEqual({ type: 'annotation-click', id: 'ab12cd', rect })
    for (const id of ['', '../../x', 'a b', '<img>', 'x'.repeat(41), 7]) {
      expect(validateReaderMessage(msg({ type: 'annotation-click', id, rect }))).toBeNull()
    }
  })

  it('placement lists keep only well-formed ids and are bounded', () => {
    const out = validateReaderMessage(msg({ type: 'placement', placed: ['a1', '<x>', 3, 'b-2'], unplaced: Array.from({ length: 9000 }, (_, i) => `id${i}`) }))!
    expect(out).toMatchObject({ type: 'placement', placed: ['a1', 'b-2'] })
    expect((out as { unplaced: string[] }).unplaced.length).toBe(5000)
    expect(validateReaderMessage(msg({ type: 'placement' }))).toEqual({ type: 'placement', placed: [], unplaced: [] })
  })

  it('selection-cleared and pointer-down carry nothing', () => {
    expect(validateReaderMessage(msg({ type: 'selection-cleared', x: 1 }))).toEqual({ type: 'selection-cleared' })
    expect(validateReaderMessage(msg({ type: 'pointer-down', target: 'x' }))).toEqual({ type: 'pointer-down' })
  })

  it('highlights to draw are validated on the reader side too', () => {
    const out = cleanPaintItems([
      { id: 'a1', color: 'rgba(255, 213, 0, 0.38)', locator },
      { id: 'a2', color: 'red; background: url(x)', locator },
      { id: 'bad id', color: 'red', locator },
      { id: 'a3', color: 'red' },
      null,
    ])
    expect(out.map((i) => i.id)).toEqual(['a1', 'a2'])
    expect(out[1].color).toBe('rgba(255, 213, 0, 0.38)')
    expect(cleanPaintItems('nope')).toEqual([])
  })
})

describe('prefs sent to the reader are still sanitized before reaching CSS', () => {
  it('rejects colour values that could break out of a declaration', () => {
    expect(cssColor('oklch(0.2 0.01 250 / 0.5)', '#000')).toBe('oklch(0.2 0.01 250 / 0.5)')
    expect(cssColor('#fff', '#000')).toBe('#fff')
    for (const bad of ['red; } body { display:none', 'url(https://x)!', 'red"', "x'y", 'a{b}', '']) expect(cssColor(bad, '#000')).toBe('#000')
  })

  it('clamps and defaults everything', () => {
    expect(cleanPrefs(null)).toMatchObject({ fontScale: 1, flow: 'scrolled', theme: { dark: false, background: '#ffffff' } })
    expect(cleanPrefs({ fontScale: 99, flow: 'sideways', theme: { dark: true, foreground: '}{' } })).toMatchObject({ fontScale: 3, flow: 'scrolled', theme: { dark: true, foreground: '#e6e6e6' } })
    expect(cleanPrefs({ flow: 'paginated', fontScale: 0.1 })).toMatchObject({ flow: 'paginated', fontScale: 0.5 })
  })
})
