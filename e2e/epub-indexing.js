// E2E: EPUB indexing works inside the app with no Python and no bundled
// script — the failure Ram hit on 2,109 books in a packaged build.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

function findOneEpub(dir, depth = 0) {
  if (depth > 4) return null
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return null }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    const full = path.join(dir, e.name)
    if (e.isFile() && e.name.toLowerCase().endsWith('.epub')) return full
    if (e.isDirectory()) {
      const found = findOneEpub(full, depth + 1)
      if (found) return found
    }
  }
  return null
}

async function main() {
  const corpus = process.env.EPUB_CORPUS ||
    path.join(os.homedir(), 'Documents/Books')
  const source = findOneEpub(corpus)
  assert.ok(source, `no EPUB found under ${corpus} (set EPUB_CORPUS)`)

  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-epub-'))
  const bookName = 'book.epub'
  fs.copyFileSync(source, path.join(rootDir, bookName))
  const appDir = path.resolve(__dirname, '..')

  let app
  try {
    app = await electron.launch({
      cwd: appDir,
      args: ['.'],
      // PATH without python3 proves we no longer shell out for EPUBs.
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, PATH: '/usr/bin:/bin' }
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByText(bookName, { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 })
    console.log(`Step 1: opened folder with ${path.basename(source)}`)

    // Background indexing should produce a full index with no Python involved
    const indexesDir = path.join(rootDir, '.proread', 'indexes')
    const deadline = Date.now() + 180000
    let indexDir = null
    while (Date.now() < deadline) {
      if (fs.existsSync(indexesDir)) {
        for (const h of fs.readdirSync(indexesDir)) {
          if (fs.existsSync(path.join(indexesDir, h, 'searchable_index.txt'))) {
            indexDir = path.join(indexesDir, h)
            break
          }
        }
      }
      if (indexDir) break
      await new Promise((r) => setTimeout(r, 500))
    }
    assert.ok(indexDir, 'EPUB was never indexed')
    console.log('Step 2: indexed without Python')

    const meta = JSON.parse(fs.readFileSync(path.join(indexDir, 'metadata.json'), 'utf-8'))
    const blocks = JSON.parse(fs.readFileSync(path.join(indexDir, 'blocks.json'), 'utf-8'))
    assert.equal(meta.documentType, 'epub')
    assert.ok(meta.totalChunks > 0, 'no chapters')
    assert.ok(blocks.length > 0, 'no blocks')
    assert.ok(blocks[0].blockId.startsWith('epub-block-'), `unexpected block id ${blocks[0].blockId}`)
    assert.ok(fs.existsSync(path.join(indexDir, 'chunks', 'chunk_0.html')), 'no chunk html')
    const searchable = fs.readFileSync(path.join(indexDir, 'searchable_index.txt'), 'utf-8')
    assert.ok(searchable.includes('div_id:') && searchable.includes('chunk_file:'), 'searchable index malformed')
    console.log(`Step 3: ${blocks.length} blocks, ${meta.totalChunks} chapters, schema intact`)

    // The book opens in the reader
    await page.getByText(bookName, { exact: true }).first().click()
    await page.waitForTimeout(3000)
    const rendered = await page.evaluate(() => document.body.innerText.length)
    assert.ok(rendered > 200, 'EPUB viewer rendered nothing')
    console.log('Step 4: book opens in the reader')

    console.log('\n✓ EPUB indexing (TypeScript, no Python) passed!')
  } finally {
    if (app) {
      await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    }
    fs.rmSync(rootDir, { recursive: true, force: true })
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1) })
