// EPUB scorecard: every corpus book, in the classic viewer and in the reader
// frame, measured the same way. Its result is the gate for making the reader
// frame the only EPUB renderer (plan R27): at least as good in every category
// on every book, and no highlight lost.
//
// For each book and engine it records: whether and how fast it opens, how
// much of the book's own table of contents is shown (and how deep), whether
// an internal link lands on its target, whether the reading position survives
// a window resize, a text-size change and a restart, how many of the fixture
// highlights are placed, and console errors.
//
//   npm run corpus:fetch && npx electron-vite build
//   node e2e/epub-scorecard.js                 # both engines; rewrites the classic baseline
//   node e2e/epub-scorecard.js --foliate-only  # new engine only, against the committed baseline
//   node e2e/epub-scorecard.js --only moby-dick
//
// Writes docs/testing/epub-scorecard.md and, when the classic engine is run,
// e2e/fixtures/epub-corpus/scorecard-classic.json. Exits 1 when the gate fails.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { _electron: electron } = require('playwright')
const { readerFrame, sectionFrames, userDataWithFoliate, sleep, shutdown } = require('./helpers/reader-frames')
const { epubFacts } = require('./helpers/epub-facts')
const { gate } = require('./helpers/scorecard-gate')

const APP = path.resolve(__dirname, '..')
const CORPUS = path.join(__dirname, 'fixtures', 'epub-corpus')
const BASELINE = path.join(CORPUS, 'scorecard-classic.json')
const REPORT = path.join(APP, 'docs', 'testing', 'epub-scorecard.md')
const RAW = path.join(APP, 'test-results', 'epub-scorecard.json')

const argv = process.argv.slice(2)
const FOLIATE_ONLY = argv.includes('--foliate-only')
const ONLY = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : null

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim()
const withTimeout = (promise, ms, what) => {
  let timer
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out: ${what}`)), ms) })
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer))
}

/** How many of `expected` appear in `shown`, in order. */
function inOrderMatches(expected, shown) {
  let at = 0
  let matched = 0
  for (const label of expected) {
    const i = shown.indexOf(label, at)
    if (i === -1) continue
    matched++
    at = i + 1
  }
  return matched
}

// --- in-page probes (serialized into the book's document) -------------------

/**
 * A snippet of text near the top of what is on screen, unique in its document.
 * `box` is the visible area in this document's coordinates.
 */
function captureAnchor(box) {
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const seen = []
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const text = n.data.replace(/\s+/g, ' ').trim()
    if (text.replace(/\s/g, '').length < 25) continue
    seen.push({ n, text })
  }
  for (const { n, text } of seen) {
    const r = document.createRange()
    r.selectNodeContents(n)
    const rect = r.getClientRects()[0]
    if (!rect) continue
    if (rect.top < box.top + 4 || rect.top > box.bottom - 40 || rect.left < box.left - 2 || rect.left > box.right - 20) continue
    const snippet = text.slice(0, 40)
    if (seen.filter((s) => s.text.includes(snippet)).length !== 1) continue
    return snippet
  }
  return null
}

/** Is the text node containing `snippet` inside the visible area? */
function snippetVisible({ snippet, box }) {
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (!n.data.replace(/\s+/g, ' ').includes(snippet)) continue
    const r = document.createRange()
    r.selectNodeContents(n)
    for (const rect of r.getClientRects()) {
      if (rect.bottom > box.top + 2 && rect.top < box.bottom - 2 && rect.right > box.left && rect.left < box.right) return true
    }
  }
  return false
}

// --- engine drivers -----------------------------------------------------------

const foliate = {
  userData: () => userDataWithFoliate(),
  async opened(page) {
    await page.locator('[data-testid="foliate-epub-view"][data-status="ready"]').waitFor({ state: 'visible', timeout: 90000 })
    const t0 = Date.now()
    while (Date.now() - t0 < 30000) {
      if ((await sectionFrames(page)).length) return
      await sleep(80)
    }
    throw new Error('no section rendered')
  },
  async toc(page) {
    await page.getByTestId('epub-toc-toggle').click()
    await sleep(300)
    const items = page.getByTestId('epub-toc-item')
    const labels = (await items.allInnerTexts()).map(clean)
    const indents = await items.evaluateAll((els) => els.map((e) => parseInt(e.style.paddingLeft, 10) || 0))
    await page.getByTestId('epub-toc-toggle').click()
    return { labels, depth: new Set(indents).size }
  },
  /** The visible area of a section document, in that document's coordinates. */
  box: () => {
    const f = window.frameElement.getBoundingClientRect()
    return { top: -f.top, left: -f.left, bottom: -f.top + window.parent.innerHeight, right: -f.left + window.parent.innerWidth }
  },
  async eachDoc(page, fn, arg) {
    for (const f of await sectionFrames(page)) {
      try {
        const box = await f.evaluate(foliate.box)
        const out = await f.evaluate(fn, arg === undefined ? box : { ...arg, box })
        if (out) return out
      } catch { /* a frame that went away */ }
    }
    return null
  },
  async goMid(page) {
    // Jump to the middle, then anchor to the text now at the top of the
    // screen. Everything the app does (contents, links, search, restoring a
    // position, scrolling) leaves the engine anchored to text; a bare jump to
    // a fraction leaves it anchored to the fraction, which is not a reading
    // position and is not what a resize should preserve.
    await readerFrame(page).evaluate(async () => {
      const view = document.querySelector('body > foliate-view')
      await view.goToFraction(0.37)
      await new Promise((r) => setTimeout(r, 700))
      const range = view.lastLocation && view.lastLocation.range
      if (range) await view.renderer.scrollToAnchor(range)
    })
    await sleep(1200)
  },
  async link(page, probe) {
    await readerFrame(page).evaluate((h) => document.querySelector('body > foliate-view').goTo(h), probe.from)
    await sleep(1200)
    // If the target's text is already on screen beside the link (a contents
    // page that repeats its headings), landing cannot be told apart from
    // staying put: not a usable probe for this book.
    if (await foliate.eachDoc(page, snippetVisible, { snippet: probe.targetText })) return null
    let clicked = false
    for (const f of await sectionFrames(page)) {
      const link = f.locator(`a[href="${probe.rawHref.replace(/"/g, '\\"')}"]`).first()
      if (!(await link.count().catch(() => 0))) continue
      await link.scrollIntoViewIfNeeded().catch(() => {})
      await link.click({ timeout: 5000 })
      clicked = true
      break
    }
    if (!clicked) return 0
    await sleep(1800)
    if (await foliate.eachDoc(page, snippetVisible, { snippet: probe.targetText })) return 1
    // A link to a note opens the note in a card over the page: that is landing too.
    for (const f of await sectionFrames(page, 'note')) {
      try {
        if (await f.evaluate((snippet) => document.body.innerText.replace(/\s+/g, ' ').includes(snippet), probe.targetText)) return 1
      } catch { /* the card went away */ }
    }
    return 0
  },
  async fontChange(page, anchor) {
    const larger = page.getByTestId('epub-font-larger')
    if (!(await larger.count())) return null // fixed layout: no text size
    await larger.click()
    await larger.click()
    await sleep(1500)
    const ok = (await foliate.eachDoc(page, snippetVisible, { snippet: anchor })) ? 1 : 0
    await page.getByTestId('epub-font-smaller').click()
    await page.getByTestId('epub-font-smaller').click()
    await sleep(1000)
    return ok
  },
  async placed(page) {
    const root = page.getByTestId('foliate-epub-view')
    const t0 = Date.now()
    while (Date.now() - t0 < 60000) {
      const v = await root.getAttribute('data-highlights-placed')
      if (v !== null && v !== '') return Number(v)
      await sleep(250)
    }
    return 0
  },
}

const classic = {
  userData: () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-e2e-userdata-'))
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ 'epub.engine': 'classic' }))
    return dir
  },
  async opened(page) {
    await page.locator('.epub-content').first().waitFor({ state: 'visible', timeout: 90000 })
    await page.waitForFunction(() => {
      const el = document.querySelector('.epub-content')
      return !!el && (el.textContent.trim().length > 0 || !!el.querySelector('img, svg'))
    }, null, { timeout: 60000 })
  },
  async toc(_page, meta) {
    // The classic contents list is the index's chapter list, one level deep.
    const labels = (meta?.chunks || []).map((c) => clean(c.title))
    return { labels, depth: labels.length ? 1 : 0 }
  },
  box: () => {
    let el = document.querySelector('.epub-content')
    while (el && el.parentElement && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement
    const r = (el || document.documentElement).getBoundingClientRect()
    return { top: r.top, left: r.left, bottom: r.bottom, right: r.right }
  },
  async eachDoc(page, fn, arg) {
    const box = await page.evaluate(classic.box)
    return page.evaluate(fn, arg === undefined ? box : { ...arg, box })
  },
  async chapter(page, index) {
    await page.getByTitle('Table of contents').click()
    await sleep(250)
    await page.locator('button.w-full.text-left.truncate').nth(index).click()
    await sleep(1800)
  },
  async goMid(page, meta) {
    const total = (meta?.chunks || []).length
    if (total > 1) await classic.chapter(page, Math.floor(total * 0.37))
    await page.evaluate(() => {
      let el = document.querySelector('.epub-content')
      while (el && el.parentElement && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement
      if (el) el.scrollTop = 0.35 * (el.scrollHeight - el.clientHeight)
    })
    await sleep(1200)
  },
  async link(page, probe, meta) {
    const base = probe.from.split('/').pop()
    const index = (meta?.chunks || []).findIndex((c) => c.original_source === probe.from || String(c.original_source || '').split('/').pop() === base)
    if (index === -1) return 0
    await classic.chapter(page, index)
    const at = await page.evaluate(({ rawHref, linkText }) => {
      const links = [...document.querySelectorAll('.epub-content a')]
      const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim()
      let i = links.findIndex((a) => a.getAttribute('href') === rawHref)
      if (i === -1) i = links.findIndex((a) => norm(a.textContent).slice(0, 80) === linkText)
      return i
    }, { rawHref: probe.rawHref, linkText: probe.linkText })
    if (at === -1) return 0
    if (await classic.eachDoc(page, snippetVisible, { snippet: probe.targetText })) return null
    const link = page.locator('.epub-content a').nth(at)
    await link.scrollIntoViewIfNeeded().catch(() => {})
    await link.click({ timeout: 5000 })
    await sleep(1800)
    return (await classic.eachDoc(page, snippetVisible, { snippet: probe.targetText })) ? 1 : 0
  },
  fontChange: async () => null, // the classic viewer has no text-size control
}

// --- one book in one engine -----------------------------------------------------

async function waitForIndex(rootDir, timeout = 600000) {
  const idx = path.join(rootDir, '.proread', 'indexes')
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    if (fs.existsSync(idx)) {
      const hash = fs.readdirSync(idx).find((h) => fs.existsSync(path.join(idx, h, 'blocks.json')) && fs.existsSync(path.join(idx, h, 'metadata.json')))
      if (hash) return JSON.parse(fs.readFileSync(path.join(idx, hash, 'metadata.json'), 'utf-8'))
    }
    await sleep(400)
  }
  throw new Error('not indexed in time')
}

async function measure(engineName, book, facts, fixtures) {
  const engine = engineName === 'foliate' ? foliate : classic
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-scorecard-'))
  const userData = engine.userData()
  const copy = path.join(rootDir, book.file)
  fs.copyFileSync(path.join(CORPUS, '.cache', book.file), copy)
  const fixture = path.join(CORPUS, 'highlights', `${book.id}.epub.md`)
  const fixtureEntry = fixtures.books[book.id] || {}
  const hasFixture = !facts.fixedLayout && !!fixtureEntry.total && fs.existsSync(fixture)
  if (engineName === 'foliate' && hasFixture) fs.copyFileSync(fixture, copy + '.md')

  const out = { opens: false, openMs: null, tocMatched: 0, tocDepth: 0, link: null, resize: null, fontChange: null, restart: null, placed: null, errors: 0, errorSamples: [], blocked: 0 }
  const watch = (page) => {
    const note = (text) => {
      // A book's own script or remote resource being refused is the sandbox
      // working, not an error in the reader.
      if (/Content Security Policy|Refused to |sandboxed|Blocked script execution/i.test(text)) { out.blocked++; return }
      out.errors++
      if (out.errorSamples.length < 3) out.errorSamples.push(text.slice(0, 200))
    }
    page.on('console', (m) => { if (m.type() === 'error') note(m.text()) })
    page.on('pageerror', (e) => note(String(e.message || e)))
  }
  const launch = async () => {
    const app = await electron.launch({
      cwd: APP, args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
    })
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await page.setViewportSize({ width: 1400, height: 900 })
      watch(page)
      await page.getByText(book.file, { exact: true }).first().waitFor({ state: 'visible', timeout: 30000 })
      return { app, page }
    } catch (err) {
      await shutdown(app)
      throw err
    }
  }

  let app = null
  try {
    let page
    ;({ app, page } = await launch())
    // The classic viewer shows the index, so it cannot open a book before it
    // is indexed; that wait is not counted. The reader frame needs no index.
    const meta = engineName === 'classic' ? await waitForIndex(rootDir) : null
    const t0 = Date.now()
    await page.getByText(book.file, { exact: true }).first().click()
    await engine.opened(page)
    out.opens = true
    out.openMs = Date.now() - t0
    await sleep(800)

    const expected = facts.toc.map((t) => clean(t.label)).filter(Boolean)
    const toc = await engine.toc(page, meta)
    out.tocMatched = inOrderMatches(expected, toc.labels)
    out.tocDepth = Math.min(toc.depth, facts.tocDepth || toc.depth)

    if (engineName === 'foliate') out.placed = hasFixture ? await foliate.placed(page) : null
    else out.placed = hasFixture ? (fixtureEntry.classicPlaced ?? 0) : null

    if (facts.linkProbe) {
      try { out.link = await engine.link(page, facts.linkProbe, meta) } catch { out.link = 0 }
    }

    // Position: somewhere in the middle, then resize, change text size, restart.
    await engine.goMid(page, meta)
    const anchor = await engine.eachDoc(page, captureAnchor)
    if (anchor) {
      await page.setViewportSize({ width: 1040, height: 780 })
      await sleep(1500)
      out.resize = (await engine.eachDoc(page, snippetVisible, { snippet: anchor })) ? 1 : 0
      await page.setViewportSize({ width: 1400, height: 900 })
      await sleep(1200)
      out.fontChange = await engine.fontChange(page, anchor)
      // Let the position be saved before quitting.
      await sleep(1500)
      await shutdown(app)
      ;({ app, page } = await launch())
      await page.getByText(book.file, { exact: true }).first().click()
      await engine.opened(page)
      await sleep(2500)
      out.restart = (await engine.eachDoc(page, snippetVisible, { snippet: anchor })) ? 1 : 0
    }
    return out
  } finally {
    await shutdown(app)
    fs.rmSync(rootDir, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
}

// --- report ---------------------------------------------------------------------

function cell(r, key, fmt = (v) => String(v)) {
  if (!r) return '–'
  if (r.crashed) return 'failed'
  const v = r[key]
  return v === null || v === undefined ? 'n/a' : fmt(v)
}
const yn = (v) => (v ? 'yes' : 'no')

function report(books, verdict, mode) {
  const lines = []
  lines.push('# EPUB scorecard')
  lines.push('')
  lines.push('Every book in the test corpus, opened in the classic EPUB viewer and in the reader frame (foliate), measured the same way by `e2e/epub-scorecard.js`. This is the gate for making the reader frame the only EPUB renderer: it must be at least as good as the classic viewer in every category on every book, and lose no highlight.')
  lines.push('')
  lines.push(`**Gate: ${verdict.pass ? 'pass' : 'fail'}**${mode === 'foliate-only' ? ' (new engine measured now; classic figures are the committed baseline in `e2e/fixtures/epub-corpus/scorecard-classic.json`)' : ''}`)
  lines.push('')
  if (!verdict.pass) {
    lines.push('Failures:')
    for (const f of verdict.failures) lines.push(`- ${f.book}: ${f.why}`)
    lines.push('')
  }
  lines.push('Each cell is classic → new. "n/a" means the category does not apply (no internal link to try; fixed-layout books have no highlights; the classic viewer has no text-size control).')
  lines.push('')
  lines.push('| Book | Opens (ms) | Contents entries (of) | Contents depth (of) | Link lands | After resize | After restart | After text size | Highlights placed (of) | Console errors |')
  lines.push('|---|---|---|---|---|---|---|---|---|---|')
  for (const [id, r] of Object.entries(books)) {
    const c = r.classic
    const f = r.foliate
    const e = r.expected || {}
    const pair = (key, fmt) => `${cell(c, key, fmt)} → ${cell(f, key, fmt)}`
    lines.push(`| ${id}${e.fixedLayout ? ' (fixed layout)' : ''} | ${pair('openMs')} | ${pair('tocMatched')} (${e.toc ?? '?'}) | ${pair('tocDepth')} (${e.tocDepth ?? '?'}) | ${pair('link', yn)} | ${pair('resize', yn)} | ${pair('restart', yn)} | ${cell(f, 'fontChange', yn)} | ${pair('placed')} (${e.highlights ?? 'n/a'}) | ${pair('errors')} |`)
  }
  lines.push('')
  const sum = (engine, key) => Object.values(books).reduce((n, r) => n + (r[engine] && typeof r[engine][key] === 'number' ? r[engine][key] : 0), 0)
  const count = (engine, key) => Object.values(books).filter((r) => r[engine] && r[engine][key] === 1).length
  const probed = (key) => Object.values(books).filter((r) => r.foliate && r.foliate[key] !== null && r.foliate[key] !== undefined && r.classic && r.classic[key] !== null && r.classic[key] !== undefined).length
  lines.push('Totals (classic → new):')
  lines.push(`- contents entries shown: ${sum('classic', 'tocMatched')} → ${sum('foliate', 'tocMatched')} of ${Object.values(books).reduce((n, r) => n + (r.expected?.toc || 0), 0)}`)
  lines.push(`- internal link lands: ${count('classic', 'link')} → ${count('foliate', 'link')} of ${probed('link')} books with a link to try`)
  lines.push(`- position kept after resize: ${count('classic', 'resize')} → ${count('foliate', 'resize')}; after restart: ${count('classic', 'restart')} → ${count('foliate', 'restart')}`)
  lines.push(`- highlights placed: ${sum('classic', 'placed')} → ${sum('foliate', 'placed')} of ${Object.values(books).reduce((n, r) => n + (r.expected?.highlights || 0), 0)}`)
  lines.push(`- console errors: ${sum('classic', 'errors')} → ${sum('foliate', 'errors')}`)
  const blocked = sum('foliate', 'blocked')
  if (blocked) lines.push(`- ${blocked} script or remote-resource attempts by books were refused by the reader frame (not counted as errors)`)
  lines.push('')
  lines.push('How to run: `npm run corpus:fetch && npx electron-vite build && node e2e/epub-scorecard.js` (add `--foliate-only` to measure only the new engine against the committed classic baseline).')
  lines.push('')
  return lines.join('\n')
}

async function main() {
  await import(pathToFileURL(path.join(APP, 'resources', 'sidecar-core.mjs')).href) // fail early if the build tree is broken
  const manifest = JSON.parse(fs.readFileSync(path.join(CORPUS, 'manifest.json'), 'utf-8'))
  const fixtures = JSON.parse(fs.readFileSync(path.join(CORPUS, 'highlights', 'baseline.json'), 'utf-8'))
  const baseline = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf-8')) : { books: {} }
  if (FOLIATE_ONLY && !Object.keys(baseline.books).length) throw new Error('--foliate-only needs the committed classic baseline')
  // Resume a partial run of the same kind.
  const books = fs.existsSync(RAW) && argv.includes('--resume') ? JSON.parse(fs.readFileSync(RAW, 'utf-8')) : {}

  for (const book of manifest.books) {
    if (ONLY && book.id !== ONLY) continue
    const file = path.join(CORPUS, '.cache', book.file)
    if (!fs.existsSync(file)) { console.log(`skip ${book.id}: not fetched (npm run corpus:fetch)`); continue }
    const facts = await epubFacts(file)
    const entry = books[book.id] || {}
    entry.expected = { toc: facts.toc.length, tocDepth: facts.tocDepth, fixedLayout: facts.fixedLayout, highlights: facts.fixedLayout ? null : (fixtures.books[book.id]?.total || null) }
    for (const engine of FOLIATE_ONLY ? ['foliate'] : ['classic', 'foliate']) {
      if (entry[engine] && !entry[engine].crashed) continue
      try {
        entry[engine] = await withTimeout(measure(engine, book, facts, fixtures), 15 * 60 * 1000, `${book.id} in ${engine}`)
      } catch (err) {
        // One engine failing on one book is a result, not the end of the run.
        entry[engine] = { crashed: String(err.message || err).split('\n')[0].slice(0, 160) }
      }
      const r = entry[engine]
      console.log(`${book.id} [${engine}] ${r.crashed ? 'FAILED ' + r.crashed : `open ${r.openMs}ms toc ${r.tocMatched}/${entry.expected.toc} depth ${r.tocDepth} link ${r.link} resize ${r.resize} font ${r.fontChange} restart ${r.restart} placed ${r.placed} errors ${r.errors}`}`)
    }
    if (FOLIATE_ONLY) entry.classic = baseline.books[book.id] || null
    books[book.id] = entry
    fs.mkdirSync(path.dirname(RAW), { recursive: true })
    fs.writeFileSync(RAW, JSON.stringify(books, null, 2))
  }

  if (!FOLIATE_ONLY && !ONLY) {
    const classicOnly = Object.fromEntries(Object.entries(books).map(([id, r]) => [id, r.classic]))
    fs.writeFileSync(BASELINE, JSON.stringify({ description: 'Classic EPUB viewer results from e2e/epub-scorecard.js: the baseline the reader frame is gated against once the classic viewer is gone.', books: classicOnly }, null, 2) + '\n')
  }
  const verdict = gate(books)
  if (!ONLY) {
    fs.mkdirSync(path.dirname(REPORT), { recursive: true })
    fs.writeFileSync(REPORT, report(books, verdict, FOLIATE_ONLY ? 'foliate-only' : 'both'))
  }
  console.log(`\ngate: ${verdict.pass ? 'pass' : 'fail'}`)
  for (const f of verdict.failures) console.log(`  ${f.book}: ${f.why}`)
  process.exitCode = verdict.pass ? 0 : 1
}

main().then(() => process.exit(process.exitCode || 0)).catch((err) => {
  console.error(err)
  process.exit(2)
})
