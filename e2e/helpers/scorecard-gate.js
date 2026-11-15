// The cutover gate: does the new EPUB engine do at least as well as the
// classic one on every book, in every category, with no highlight lost?
//
// Pure, so the rule itself is unit tested (scorecard-gate.test.ts). The
// measuring is e2e/epub-scorecard.js.
//
// A book's result per engine:
//   { opens, openMs, tocMatched, tocDepth, link, resize, fontChange, restart,
//     placed, errors, crashed }
// `null` in a category means "not applicable to this book or engine" (no
// internal link to probe; fixed layout has no highlights; the classic viewer
// has no text-size control). A category is compared only when both engines
// have a value.

const CATEGORIES = [
  // key, label, higher is better?
  ['opens', 'opens', true],
  ['tocMatched', 'contents entries', true],
  ['tocDepth', 'contents depth', true],
  ['link', 'link landing', true],
  ['resize', 'position after resize', true],
  ['restart', 'position after restart', true],
  ['placed', 'highlights placed', true],
  ['errors', 'console errors', false],
]

/** Open time may be slower, but not by much: twice as long, or three seconds, whichever is more. */
const openTimeOk = (classicMs, foliateMs) => foliateMs <= Math.max(classicMs * 2, classicMs + 3000)

/**
 * Compare per-book results. `books` is { [id]: { classic, foliate, expected? } }.
 * Returns { pass, failures: [{ book, category, classic, foliate, why }] }.
 */
function gate(books) {
  const failures = []
  for (const [book, r] of Object.entries(books)) {
    const c = r.classic
    const f = r.foliate
    if (!f) { failures.push({ book, category: 'run', why: 'no result for the new engine' }); continue }
    if (f.crashed) { failures.push({ book, category: 'run', why: `the new engine failed: ${f.crashed}` }); continue }
    // A book the classic engine could not run at all cannot be regressed.
    if (!c || c.crashed) continue
    for (const [key, label, higherIsBetter] of CATEGORIES) {
      const cv = typeof c[key] === 'boolean' ? Number(c[key]) : c[key]
      const fv = typeof f[key] === 'boolean' ? Number(f[key]) : f[key]
      if (cv === null || cv === undefined || fv === null || fv === undefined) continue
      const worse = higherIsBetter ? fv < cv : fv > cv
      if (!worse) continue
      const why = key === 'placed'
        ? `${cv - fv} highlight${cv - fv === 1 ? '' : 's'} lost (classic ${cv}, new ${fv})`
        : `${label}: classic ${cv}, new ${fv}`
      failures.push({ book, category: key, classic: cv, foliate: fv, why })
    }
    if (typeof c.openMs === 'number' && typeof f.openMs === 'number' && c.opens && f.opens && !openTimeOk(c.openMs, f.openMs)) {
      failures.push({ book, category: 'openMs', classic: c.openMs, foliate: f.openMs, why: `opens too slowly: classic ${c.openMs} ms, new ${f.openMs} ms` })
    }
  }
  return { pass: failures.length === 0, failures }
}

module.exports = { gate, openTimeOk, CATEGORIES }
