/**
 * Citation scroll test — fully synthetic (no personal library).
 * Tests: click citation → click unrelated file → click next citation → repeat.
 *
 * Two phases: launch once so the app indexes the synthetic PDF, read the
 * content-derived block ids from the index it wrote, then relaunch with a
 * citation message built from those real ids.
 *
 * Run: node e2e/citation-scroll-test.js
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')
const { buildPdf } = require('./helpers/build-pdf')

async function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

const appDir = path.resolve(__dirname, '..')

function launch(rootDir, extraEnv = {}) {
  return electron.launch({
    cwd: appDir, args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, ...extraEnv },
  })
}

async function waitForIndex(rootDir) {
  const idx = path.join(rootDir, '.proread', 'indexes')
  const deadline = Date.now() + 180000
  while (Date.now() < deadline) {
    if (fs.existsSync(idx)) {
      for (const h of fs.readdirSync(idx)) {
        const bp = path.join(idx, h, 'blocks.json')
        const mp = path.join(idx, h, 'metadata.json')
        if (fs.existsSync(bp) && fs.existsSync(mp)) {
          const meta = JSON.parse(fs.readFileSync(mp, 'utf-8'))
          if (meta.documentType === 'pdf' || !meta.documentType) return { hash: h, blocks: JSON.parse(fs.readFileSync(bp, 'utf-8')) }
        }
      }
    }
    await sleep(500)
  }
  throw new Error('index never appeared')
}

async function main() {
  const artifactsDir = path.join(appDir, 'test-results', 'scroll-test')
  fs.mkdirSync(artifactsDir, { recursive: true })
  for (const f of fs.readdirSync(artifactsDir)) fs.unlinkSync(path.join(artifactsDir, f))

  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-citescroll-'))
  const pages = []
  for (let p = 1; p <= 12; p++) pages.push(`Synthetic page ${p} discusses citation scrolling behavior`)
  fs.writeFileSync(path.join(rootDir, 'paper.pdf'), buildPdf(pages))
  fs.writeFileSync(path.join(rootDir, 'other.pdf'), buildPdf(['An unrelated document to navigate away to']))

  // Phase 1: index
  console.log('Phase 1: indexing synthetic library...')
  let app = await launch(rootDir)
  let page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  const { hash, blocks } = await waitForIndex(rootDir)
  await sleep(1500)
  await Promise.race([app.close().catch(() => {}), sleep(5000)])

  // Pick three blocks on late pages so citation clicks must scroll
  const late = blocks.filter(b => b.page >= 8)
  const cites = (late.length >= 3 ? late : blocks).slice(0, 3)
  if (cites.length < 3) throw new Error(`only ${cites.length} blocks indexed`)
  // The citations live in a markdown note — the real in-app citation surface
  // (the old chat-message harness was removed with the in-process agent).
  const noteBody = [
    '# Synthetic citation scroll note',
    ...cites.map((b, i) => `Point ${i + 1} is supported by the text [cite:${hash}:${b.blockId}]`),
  ].join('\n\n')
  fs.writeFileSync(path.join(rootDir, 'notes.md'), noteBody)
  console.log('Citation note:\n', noteBody, '\n')

  const openNoteInPreview = async () => {
    await page.getByText('notes.md', { exact: true }).first().click()
    const previewBtn = page.getByText('Preview', { exact: true }).first()
    if (await previewBtn.count()) { try { await previewBtn.click() } catch {} }
    await page.getByTestId('twr-citation-button').first().waitFor({ state: 'visible', timeout: 20000 })
  }

  try {
    // Phase 2: drive citations
    app = await launch(rootDir)
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    console.log('App launched')

    await openNoteInPreview()
    const allCiteBtns = page.getByTestId('twr-citation-button')
    const count = await allCiteBtns.count()
    console.log(`Found ${count} citation buttons\n`)
    await page.screenshot({ path: path.join(artifactsDir, '00-initial.png') })

    for (let i = 0; i < Math.min(count, cites.length); i++) {
      const cite = cites[i]
      console.log(`--- Citation ${i + 1}: ${cite.blockId} (page ${cite.page}) ---`)
      if (i > 0) await openNoteInPreview()
      const btn = allCiteBtns.nth(i)
      await btn.scrollIntoViewIfNeeded()
      await btn.click()
      await sleep(i === 0 ? 5000 : 3000)
      await page.screenshot({ path: path.join(artifactsDir, `${String(i + 1).padStart(2, '0')}a-cite.png`) })

      const info = await page.evaluate(() => {
        const pageInput = document.querySelector('[data-testid="pdf-page-input"]')
        const highlight = document.querySelector('[data-testid="pdf-highlight"]')
        let hlInfo = null
        if (highlight) {
          const rect = highlight.getBoundingClientRect()
          hlInfo = {
            page: highlight.getAttribute('data-highlight-page'),
            top: Math.round(rect.top),
            inViewport: rect.top >= 0 && rect.bottom <= window.innerHeight,
          }
        }
        return { currentPage: pageInput instanceof HTMLInputElement ? pageInput.value : '?', highlight: hlInfo }
      })
      console.log(`  Page: ${info.currentPage}, Highlight: ${info.highlight ? `page=${info.highlight.page} top=${info.highlight.top} visible=${info.highlight.inViewport}` : 'NONE'}`)
      if (String(info.currentPage) !== String(cite.page)) {
        throw new Error(`citation ${i + 1}: expected page ${cite.page}, got ${info.currentPage}`)
      }
      if (!info.highlight || !info.highlight.inViewport) {
        throw new Error(`citation ${i + 1}: highlight missing or off-screen`)
      }

      // Navigate away to the unrelated file, then the next citation must
      // still land correctly.
      if (i < cites.length - 1) {
        await page.getByText('other.pdf', { exact: true }).first().click()
        await sleep(2000)
        await page.screenshot({ path: path.join(artifactsDir, `${String(i + 1).padStart(2, '0')}b-unrelated.png`) })
        console.log('  → Opened unrelated file')
      }
    }

    console.log('\n✓ Citation scroll test passed!')
  } catch (err) {
    if (page) await page.screenshot({ path: path.join(artifactsDir, 'failure.png'), fullPage: true }).catch(() => {})
    throw err
  } finally {
    if (app) await Promise.race([app.close().catch(() => {}), sleep(5000)])
  }
}

main().catch((err) => { console.error(err); process.exit(1) })
