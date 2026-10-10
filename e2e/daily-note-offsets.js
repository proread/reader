// E2E: daily notes for yesterday / tomorrow via the command palette.
// Each opens daily_notes/YYYY-MM-DD.md for the right calendar day, creating
// it only if missing — an existing note is opened, never overwritten.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

const stamp = (offset) => {
  const n = new Date()
  const d = new Date(n.getFullYear(), n.getMonth(), n.getDate() + offset)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-daily-'))
  const dir = path.join(rootDir, 'daily_notes')
  fs.mkdirSync(dir)
  const yesterday = path.join(dir, `${stamp(-1)}.md`)
  fs.writeFileSync(yesterday, `# ${stamp(-1)}\n\nEXISTING YESTERDAY CONTENT\n`)
  let app
  try {
    app = await electron.launch({
      cwd: path.resolve(__dirname, '..'), args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir },
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByText('daily_notes', { exact: true }).first().waitFor({ timeout: 15000 })

    const run = async (label) => {
      // Focus starts in the terminal, which would eat the keystrokes; use
      // the palette button instead of the shortcut.
      await page.getByTitle('Command palette (⌘⇧P)').click()
      await page.getByPlaceholder('Type a command...').waitFor({ timeout: 5000 })
      await page.keyboard.type(label)
      await page.waitForTimeout(300)
      await page.keyboard.press('Enter')
    }

    await run("Yesterday's Daily Note")
    await page.waitForFunction(
      () => (document.querySelector('.cm-content')?.textContent || '').includes('EXISTING YESTERDAY CONTENT'),
      undefined, { timeout: 10000 })
    assert.equal(fs.readFileSync(yesterday, 'utf-8'), `# ${stamp(-1)}\n\nEXISTING YESTERDAY CONTENT\n`)
    console.log(`Step 1: yesterday (${stamp(-1)}) opened, existing content untouched`)

    await run("Tomorrow's Daily Note")
    const tomorrow = path.join(dir, `${stamp(1)}.md`)
    for (let i = 0; i < 50 && !fs.existsSync(tomorrow); i++) await page.waitForTimeout(100)
    assert.equal(fs.readFileSync(tomorrow, 'utf-8'), `# ${stamp(1)}\n\n`)
    await page.waitForFunction((s) => (document.querySelector('.cm-content')?.textContent || '').includes(s), `# ${stamp(1)}`, { timeout: 10000 })
    console.log(`Step 2: tomorrow (${stamp(1)}) created and opened`)
    console.log('\n✓ daily-note-offsets e2e passed!')
  } finally {
    if (app) await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    fs.rmSync(rootDir, { recursive: true, force: true })
  }
}
main().catch((e) => { console.error(e); process.exit(1) })
