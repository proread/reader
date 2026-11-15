// Generates the highlight fixtures the placement test measures against.
//
// For every reflowable book in the corpus this opens the book in the CLASSIC
// EPUB viewer and makes a fixed, seeded set of highlights through the real
// path a reader uses (select text → Highlight → annotationAdd). It then
// reopens the book and records which of those highlights the classic viewer
// actually paints. The sidecars and that baseline are committed:
//
//   e2e/fixtures/epub-corpus/highlights/<book-id>.epub.md
//   e2e/fixtures/epub-corpus/highlights/baseline.json
//
// src/renderer/src/reader/placement.corpus.test.ts then checks that the new
// engine's matcher places at least as many of each book's highlights.
//
// This is a generator, not a test: run it only to (re)build the fixtures,
// and only while the classic viewer still exists.
//
//   npm run corpus:fetch && npx electron-vite build
//   node e2e/epub-fixture-highlights.js [--only <book-id>] [--missing]
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const JSZip = require('jszip')
const { pathToFileURL } = require('node:url')
const { _electron: electron } = require('playwright')

const APP = path.resolve(__dirname, '..')
const CORPUS = path.join(__dirname, 'fixtures', 'epub-corpus')
const OUT = path.join(CORPUS, 'highlights')
const CHAPTERS_PER_BOOK = 5
const KINDS = ['inside', 'across', 'block', 'repeat']
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Deterministic PRNG so a rebuild selects the same passages. */
function prng(seedText) {
  let h = 1779033703 ^ seedText.length
  for (let i = 0; i < seedText.length; i++) { h = Math.imul(h ^ seedText.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19) }
  let a = h >>> 0
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

async function isFixedLayout(file) {
  const zip = await JSZip.loadAsync(fs.readFileSync(file))
  const container = await zip.file('META-INF/container.xml').async('string')
  const opfPath = /full-path="([^"]+)"/.exec(container)?.[1]
  const opf = opfPath ? await zip.file(opfPath).async('string') : ''
  return /rendition:layout[^>]*>\s*pre-paginated/.test(opf)
}

async function launch(rootDir, userData) {
  const app = await electron.launch({
    cwd: APP, args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1400, height: 900 })
    return { app, page }
  } catch (err) {
    await shutdown(app)
    throw err
  }
}

/**
 * Close the app and make sure its process is gone. An instance that lingers
 * after close() keeps every later launch from opening a window.
 */
async function shutdown(app) {
  if (!app) return
  let proc = null
  try { proc = app.process() } catch { /* already gone */ }
  await Promise.race([app.close().catch(() => {}), sleep(8000)])
  try { proc && proc.exitCode === null && proc.kill('SIGKILL') } catch { /* already gone */ }
  await sleep(500)
}

async function waitForIndex(rootDir, timeout = 600000) {
  const idx = path.join(rootDir, '.proread', 'indexes')
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    if (fs.existsSync(idx) && fs.readdirSync(idx).some((h) => fs.existsSync(path.join(idx, h, 'blocks.json')) && fs.existsSync(path.join(idx, h, 'metadata.json')))) return
    await sleep(500)
  }
  throw new Error('not indexed in time')
}

const counter = (page) => page.locator('span', { hasText: /^\d+ \/ \d+$/ }).first()
async function chapterPos(page) {
  const m = /^(\d+) \/ (\d+)$/.exec((await counter(page).innerText()).trim())
  return { current: Number(m[1]) - 1, total: Number(m[2]) }
}
async function gotoChapter(page, target) {
  for (let guard = 0; guard < 400; guard++) {
    const { current } = await chapterPos(page)
    if (current === target) break
    const button = counter(page).locator(current < target ? 'xpath=following-sibling::button[1]' : 'xpath=preceding-sibling::button[1]')
    await button.click()
    await page.waitForFunction((want) => {
      const el = [...document.querySelectorAll('span')].find((s) => /^\d+ \/ \d+$/.test(s.textContent.trim()))
      return el && Number(el.textContent.split('/')[0]) - 1 !== want
    }, current, { timeout: 15000 })
  }
  await sleep(1500) // the classic view re-applies its HTML a few times after a chapter loads
}

/** Make one selection of the given kind in the chapter on screen; returns its text or null. */
function makeSelection(page, kind, r) {
  return page.evaluate(({ kind, r }) => {
    const root = document.querySelector('.epub-content')
    if (!root) return null
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const nodes = []
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.parentElement.closest('mark, script, style')) continue
      if (n.data.trim().length >= 30) nodes.push(n)
    }
    if (!nodes.length) return null
    const pick = (arr, x) => arr[Math.min(arr.length - 1, Math.floor(x * arr.length))]
    const wordStart = (text, at) => { const i = text.indexOf(' ', at); return i === -1 ? 0 : i + 1 }
    const range = document.createRange()
    const node = pick(nodes, r[0])

    if (kind === 'inside') {
      const start = wordStart(node.data, Math.floor(r[1] * Math.max(1, node.data.length - 40)))
      const end = Math.min(node.data.length, start + 20 + Math.floor(r[2] * 70))
      range.setStart(node, start); range.setEnd(node, end)
    } else if (kind === 'across') {
      // Start near the end of one text node and run on into what follows:
      // inline markup, note references, the next paragraph.
      const all = []
      const w2 = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let n = w2.nextNode(); n; n = w2.nextNode()) if (!n.parentElement.closest('mark, script, style')) all.push(n)
      const from = all.indexOf(node)
      range.setStart(node, wordStart(node.data, Math.max(0, node.data.length - 28)))
      let need = 50 + Math.floor(r[1] * 60)
      let last = node; let lastOffset = node.data.length
      for (let i = from + 1; i < all.length && need > 0; i++) {
        const take = Math.min(all[i].data.length, need)
        last = all[i]; lastOffset = take; need -= take
      }
      range.setEnd(last, lastOffset)
    } else if (kind === 'block') {
      const block = node.parentElement.closest('p, li, blockquote, dd, h1, h2, h3, h4') || node.parentElement
      range.selectNodeContents(block)
    } else {
      // A phrase that occurs more than once in the chapter: select a later occurrence.
      const counts = new Map()
      for (const n of nodes) {
        const words = n.data.split(/\s+/).filter(Boolean)
        for (let i = 0; i + 3 <= words.length; i++) {
          const phrase = words.slice(i, i + 3).join(' ')
          if (phrase.length < 12) continue
          const hits = counts.get(phrase) || []
          hits.push(n); counts.set(phrase, hits)
        }
      }
      const repeated = [...counts.entries()].filter(([, hits]) => hits.length >= 2)
      if (!repeated.length) return null
      const [phrase, hits] = pick(repeated, r[1])
      const target = hits[hits.length - 1]
      const at = target.data.indexOf(phrase)
      if (at === -1) return null
      range.setStart(target, at); range.setEnd(target, at + phrase.length)
    }
    const text = range.toString().trim()
    if (text.length < 8) return null
    const sel = window.getSelection()
    sel.removeAllRanges(); sel.addRange(range)
    const el = range.startContainer.parentElement
    el.scrollIntoView({ block: 'center' })
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    return text
  }, { kind, r })
}

async function runBook(core, book) {
  const src = path.join(CORPUS, '.cache', book.file)
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-fixture-hl-'))
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-fixture-ud-'))
  const copy = path.join(rootDir, book.file)
  const sidecar = copy + '.md'
  fs.copyFileSync(src, copy)
  const rand = prng(book.id)
  const count = () => (fs.existsSync(sidecar) ? core.parseSidecar(fs.readFileSync(sidecar, 'utf-8')).annotations.length : 0)
  const made = [] // { id, kind, chapter }
  let app
  try {
    let page
    ;({ app, page } = await launch(rootDir, userData))
    await page.getByText(book.file, { exact: true }).first().waitFor({ state: 'visible', timeout: 20000 })
    await waitForIndex(rootDir)
    await page.getByText(book.file, { exact: true }).first().click()
    await page.locator('.epub-content').first().waitFor({ state: 'visible', timeout: 60000 })
    await sleep(2500)
    const { total } = await chapterPos(page)
    if (process.env.DEBUG_FIXTURES) console.log('  chapters', total)

    const pool = Array.from({ length: Math.min(total, 30) }, (_, i) => i)
    const chapters = []
    while (pool.length && chapters.length < CHAPTERS_PER_BOOK * 2) chapters.push(pool.splice(Math.floor(rand() * pool.length), 1)[0])
    chapters.sort((a, b) => a - b)

    let used = 0
    for (const chapter of chapters) {
      if (used >= CHAPTERS_PER_BOOK) break
      await gotoChapter(page, chapter)
      const length = await page.evaluate(() => (document.querySelector('.epub-content')?.textContent || '').trim().length)
      if (process.env.DEBUG_FIXTURES) console.log('  chapter', chapter, 'length', length)
      if (length < 400) continue // cover, title page, image-only
      used++
      for (const kind of KINDS) {
        const before = count()
        const text = await makeSelection(page, kind, [rand(), rand(), rand()])
        if (process.env.DEBUG_FIXTURES) console.log('   ', kind, JSON.stringify((text || '').slice(0, 60)))
        if (!text) continue
        const button = page.locator('#selection-ask-menu').getByText('Highlight', { exact: true })
        try { await button.click({ timeout: 3000 }) } catch (e) { if (process.env.DEBUG_FIXTURES) console.log('    no toolbar', e.message.split('\n')[0]); continue }
        const t0 = Date.now()
        while (Date.now() - t0 < 4000 && count() === before) await sleep(100)
        if (count() === before) { if (process.env.DEBUG_FIXTURES) console.log('    not saved'); continue } // the classic viewer refused it (no index block)
        const anns = core.parseSidecar(fs.readFileSync(sidecar, 'utf-8')).annotations
        const known = new Set(made.map((m) => m.id))
        const fresh = anns.find((a) => !known.has(a.id))
        if (fresh) made.push({ id: fresh.id, kind, chapter })
        await sleep(700)
      }
    }
    await shutdown(app)

    // What does the classic viewer paint when the book is opened again?
    ;({ app, page } = await launch(rootDir, userData))
    await page.getByText(book.file, { exact: true }).first().click()
    await page.locator('.epub-content').first().waitFor({ state: 'visible', timeout: 60000 })
    const placed = new Set()
    for (const chapter of [...new Set(made.map((m) => m.chapter))].sort((a, b) => a - b)) {
      await gotoChapter(page, chapter)
      await sleep(3500) // the classic repaint timers run to 3s
      const ids = await page.evaluate(() => [...new Set([...document.querySelectorAll('mark[data-annotation-id]')].map((m) => m.getAttribute('data-annotation-id')))])
      for (const id of ids) if (made.some((m) => m.id === id && m.chapter === chapter)) placed.add(id)
    }
    await shutdown(app)
    app = null

    fs.mkdirSync(OUT, { recursive: true })
    if (made.length) fs.copyFileSync(sidecar, path.join(OUT, `${book.id}.epub.md`))
    return {
      total: made.length,
      classicPlaced: placed.size,
      highlights: made.map((m) => ({ ...m, classic: placed.has(m.id) })),
    }
  } finally {
    await shutdown(app)
    fs.rmSync(rootDir, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
}

async function main() {
  const core = await import(pathToFileURL(path.join(APP, 'resources', 'sidecar-core.mjs')).href)
  const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null
  // --missing: only books with no entry yet, or whose last run failed.
  const missingOnly = process.argv.includes('--missing')
  const manifest = JSON.parse(fs.readFileSync(path.join(CORPUS, 'manifest.json'), 'utf-8'))
  const baselinePath = path.join(OUT, 'baseline.json')
  const baseline = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, 'utf-8')) : { description: '', books: {} }
  baseline.description = 'Per corpus book: the seeded highlights made through the classic EPUB viewer, and which of them it paints on reopen. Generated by e2e/epub-fixture-highlights.js.'

  for (const book of manifest.books) {
    if (only && book.id !== only) continue
    if (missingOnly && baseline.books[book.id] && !baseline.books[book.id].error) continue
    const file = path.join(CORPUS, '.cache', book.file)
    if (!fs.existsSync(file)) { console.log(`skip ${book.id}: not fetched (npm run corpus:fetch)`); continue }
    if (await isFixedLayout(file)) {
      baseline.books[book.id] = { fixedLayout: true }
      console.log(`${book.id}: fixed layout — no highlights (see VENDORED.md)`)
    } else {
      try {
        const result = await runBook(core, book)
        baseline.books[book.id] = result
        console.log(`${book.id}: ${result.total} highlights made, classic paints ${result.classicPlaced}`)
      } catch (err) {
        console.log(`${book.id}: FAILED ${err.message.split('\n')[0]}`)
        baseline.books[book.id] = { error: err.message.split('\n')[0] }
      }
    }
    fs.mkdirSync(OUT, { recursive: true })
    const ordered = { description: baseline.description, books: Object.fromEntries(Object.entries(baseline.books).sort(([a], [b]) => a.localeCompare(b))) }
    fs.writeFileSync(baselinePath, JSON.stringify(ordered, null, 2) + '\n')
  }
}

main().catch((err) => { console.error(err); process.exit(1) })
