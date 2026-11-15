// E2E: the reader frame is the only EPUB renderer.
//
// With no setting at all an EPUB opens in the reader frame, and an old
// settings.json that still says `"epub.engine": "classic"` (the rollout
// switch that no longer exists) is ignored without error, and the key is
// left in the file rather than deleted.
//
// Run after `npx electron-vite build`:  node e2e/epub-cutover.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { _electron: electron } = require('playwright')
const { readerFrame, waitForSection, shutdown } = require('./helpers/reader-frames')

const APP = path.resolve(__dirname, '..')
const BOOK = path.join(__dirname, 'fixtures', 'epub-corpus', 'synthetic', 'rich-book.epub')

async function openBookWith(settings) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-cutover-'))
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-cutover-ud-'))
  fs.copyFileSync(BOOK, path.join(rootDir, 'rich-book.epub'))
  const settingsFile = path.join(userData, 'settings.json')
  if (settings !== undefined) fs.writeFileSync(settingsFile, settings)
  const errors = []
  const app = await electron.launch({
    cwd: APP, args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    page.on('pageerror', (e) => errors.push(String(e.message || e)))
    await page.getByText('rich-book.epub', { exact: true }).first().click()
    await page.locator('[data-testid="foliate-epub-view"][data-status="ready"]').waitFor({ state: 'visible', timeout: 30000 })
    await waitForSection(page, (t) => /Chapter 1: Harbour/.test(t))
    assert.ok(readerFrame(page), 'the book is rendered by the reader frame')
    assert.equal(await page.locator('.epub-content').count(), 0, 'the chunked index view is not used for an EPUB')
    assert.deepEqual(errors, [], 'no errors while opening')
    return { after: fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile, 'utf-8') : null }
  } finally {
    await shutdown(app)
    fs.rmSync(rootDir, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
}

async function main() {
  await openBookWith(undefined)
  console.log('1. with no settings at all, an EPUB opens in the reader frame')

  const stale = '{\n  // from an older version\n  "epub.engine": "classic",\n  "tree.sortBy": "modified"\n}\n'
  const { after } = await openBookWith(stale)
  // The app adds its own defaults to the file; what was there stays.
  assert.ok(after.includes('// from an older version'), 'the comment survives')
  assert.ok(after.includes('"epub.engine": "classic"'), 'the old key is preserved, not deleted')
  assert.ok(after.includes('"tree.sortBy": "modified"'), 'other settings survive')
  console.log('2. a stale "epub.engine": "classic" is ignored; the file keeps it and everything else')

  await openBookWith('{ "epub.engine": 42 }')
  console.log('3. a nonsense value for the old key is ignored too')

  console.log('\nPASS epub-cutover')
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(err)
  process.exit(1)
})
