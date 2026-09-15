// E2E: PDFs index in-process via pdf.js — no Python, no PyMuPDF, no subprocess.
//
// Guards the whole path the app actually uses: open a folder, let the sweep
// index a PDF, and check the index it wrote is the shape the rest of the app
// expects (block ids, 1-based pages, normalized bboxes, searchable_index.txt).
// The old indexer shelled out to a python3 that had to have PyMuPDF installed,
// which is why this needs to keep working on a machine with neither.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')
const { buildPdf } = require('./helpers/build-pdf')

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-pdfidx-'))
  const pdfPath = path.join(rootDir, 'paper.pdf')
  // Kept short on purpose: the fixture writes one 24pt line per page, and
  // pdf.js drops glyphs that fall outside the page box, so a long line would
  // be truncated by the fixture rather than by anything under test.
  const pages = ['Retrieval augmented text', 'Method indexes each block', 'Results beat the baseline']
  fs.writeFileSync(pdfPath, buildPdf(pages))

  const appDir = path.resolve(__dirname, '..')
  let app
  try {
    app = await electron.launch({
      cwd: appDir,
      args: ['.'],
      // PATH without a python3 would be ideal; instead assert positively that
      // no indexer subprocess is ever spawned (see the log check below).
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir },
    })
    const logs = []
    app.process().stdout.on('data', (d) => logs.push(String(d)))
    app.process().stderr.on('data', (d) => logs.push(String(d)))

    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByText('paper.pdf', { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 })

    const indexes = path.join(rootDir, '.proread', 'indexes')
    const deadline = Date.now() + 60000
    let blocksFile = null
    while (Date.now() < deadline) {
      if (fs.existsSync(indexes)) {
        for (const hash of fs.readdirSync(indexes)) {
          const candidate = path.join(indexes, hash, 'blocks.json')
          if (fs.existsSync(candidate)) blocksFile = candidate
        }
      }
      if (blocksFile) break
      await new Promise((r) => setTimeout(r, 300))
    }
    assert.ok(blocksFile, 'PDF was never indexed')
    console.log('Step 1: PDF indexed in-process')

    const blocks = JSON.parse(fs.readFileSync(blocksFile, 'utf-8'))
    assert.ok(blocks.length >= pages.length, `expected >= ${pages.length} blocks, got ${blocks.length}`)

    // Every page's text must be present, on its own 1-based page number.
    for (let i = 0; i < pages.length; i++) {
      const needle = pages[i].replace(/\s+/g, '').toLowerCase()
      const onPage = blocks
        .filter((b) => b.page === i + 1)
        .map((b) => String(b.text).replace(/\s+/g, '').toLowerCase())
        .join('')
      assert.ok(onPage.includes(needle), `page ${i + 1} text missing; got ${JSON.stringify(onPage.slice(0, 80))}`)
    }
    console.log('Step 2: every page extracted, on the right page number')

    for (const b of blocks) {
      assert.match(b.blockId, /^b-[a-f0-9]{10}(~\d+)?$/, `bad block id ${b.blockId}`)
      assert.ok(b.page >= 1, 'page numbers must be 1-based')
      if (b.bbox) {
        assert.equal(b.bbox.length, 4)
        for (const v of b.bbox) {
          assert.ok(v >= -0.02 && v <= 1.05, `bbox out of page: ${JSON.stringify(b.bbox)}`)
        }
      }
    }
    console.log('Step 3: block ids, pages and bboxes are well-formed')

    // The agent-facing index has to be written alongside blocks.json.
    const searchable = path.join(path.dirname(blocksFile), 'searchable_index.txt')
    const text = fs.readFileSync(searchable, 'utf-8')
    assert.match(text, /block_id:b-[a-f0-9]{10}(~\d+)? page:1 bbox:\[/, 'searchable_index.txt malformed')
    assert.ok(text.includes(pages[0]), `searchable index missing body text: ${text.slice(0, 120)}`)
    console.log('Step 4: searchable_index.txt written for agents')

    // No Python anywhere: the old path logged the command it shelled out to.
    const joined = logs.join('')
    assert.ok(!/Running (pdf|epub) indexer|python3|PyMuPDF|fitz/i.test(joined),
      `indexer shelled out to Python: ${joined.slice(0, 300)}`)
    console.log('Step 5: no Python subprocess was spawned')

    console.log('\n✓ PDF indexing passed!')
  } finally {
    if (app) await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    fs.rmSync(rootDir, { recursive: true, force: true })
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1) })
