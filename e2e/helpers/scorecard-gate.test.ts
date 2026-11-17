import { describe, expect, test } from 'vitest'
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { gate, openTimeOk } = require('./scorecard-gate.js')

const good = { opens: true, openMs: 900, tocMatched: 40, tocDepth: 3, link: 1, resize: 1, fontChange: 1, restart: 1, placed: 19, errors: 0 }
const classic = { opens: true, openMs: 700, tocMatched: 12, tocDepth: 1, link: 0, resize: 1, fontChange: null, restart: 0, placed: 19, errors: 0 }

describe('cutover gate', () => {
  test('passes when the new engine is at least as good everywhere', () => {
    expect(gate({ book: { classic, foliate: good } })).toEqual({ pass: true, failures: [] })
  })

  test('AE7: one highlight fewer fails the gate even when every other category wins', () => {
    const r = gate({ book: { classic, foliate: { ...good, placed: 18 } } })
    expect(r.pass).toBe(false)
    expect(r.failures).toHaveLength(1)
    expect(r.failures[0]).toMatchObject({ book: 'book', category: 'placed', classic: 19, foliate: 18 })
    expect(r.failures[0].why).toBe('1 highlight lost (classic 19, new 18)')
  })

  test('placing more highlights than the classic viewer is fine', () => {
    expect(gate({ book: { classic: { ...classic, placed: 15 }, foliate: good } }).pass).toBe(true)
  })

  test('a category that does not apply to an engine or book is not compared', () => {
    // No text-size control in the classic viewer; no highlights on fixed layout; no link to probe.
    const c = { ...classic, link: null, placed: null }
    const f = { ...good, link: null, placed: null, fontChange: 0 }
    expect(gate({ fixed: { classic: c, foliate: f } }).pass).toBe(true)
  })

  test('more console errors than classic fails', () => {
    const r = gate({ book: { classic, foliate: { ...good, errors: 2 } } })
    expect(r.failures.map((x: { category: string }) => x.category)).toEqual(['errors'])
  })

  test('a regression in any single category is reported with the book', () => {
    const r = gate({
      a: { classic, foliate: good },
      b: { classic: { ...classic, restart: 1 }, foliate: { ...good, restart: 0 } },
    })
    expect(r.pass).toBe(false)
    expect(r.failures).toEqual([expect.objectContaining({ book: 'b', category: 'restart' })])
  })

  test('a book that crashes the new engine fails; the run still reports the others', () => {
    const r = gate({
      a: { classic, foliate: { crashed: 'timed out opening' } },
      b: { classic, foliate: good },
    })
    expect(r.pass).toBe(false)
    expect(r.failures).toEqual([expect.objectContaining({ book: 'a', category: 'run' })])
  })

  test('a book only the classic engine fails on cannot be regressed', () => {
    expect(gate({ a: { classic: { crashed: 'no index' }, foliate: good } }).pass).toBe(true)
  })

  test('a missing result for the new engine fails', () => {
    expect(gate({ a: { classic } }).pass).toBe(false)
  })

  test('open time may be slower only within the allowance', () => {
    expect(openTimeOk(700, 3600)).toBe(true) // within classic + 3 s
    expect(openTimeOk(700, 3800)).toBe(false)
    expect(openTimeOk(4000, 7900)).toBe(true) // within twice as long
    expect(openTimeOk(4000, 8100)).toBe(false)
    const r = gate({ book: { classic, foliate: { ...good, openMs: 9000 } } })
    expect(r.failures.map((x: { category: string }) => x.category)).toEqual(['openMs'])
  })
})
