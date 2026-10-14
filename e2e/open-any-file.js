// E2E: the file tree shows every file (not just recognized document types),
// non-document text files open in a generic code/text reader (with syntax
// highlighting when the extension is recognized), binary files show an error
// instead of garbled content, and Cmd+J toggles focus between the main
// viewer area and the terminal.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-openany-'))
  fs.writeFileSync(path.join(rootDir, 'script.py'), 'def hello():\n    return "world"\n')
  fs.writeFileSync(path.join(rootDir, 'notes.txt'), 'plain text notes\nline two\n')
  fs.writeFileSync(path.join(rootDir, 'photo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x00, 0x03, 0x00]))
  const appDir = path.resolve(__dirname, '..')
  const artifactsDir = path.join(appDir, 'test-results')
  fs.mkdirSync(artifactsDir, { recursive: true })

  let app
  let page
  try {
    app = await electron.launch({
      cwd: appDir,
      args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir }
    })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')

    // All three previously-hidden file types show up in the tree.
    await page.getByText('script.py', { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 })
    await page.getByText('notes.txt', { exact: true }).first().waitFor({ state: 'visible', timeout: 5000 })
    await page.getByText('photo.png', { exact: true }).first().waitFor({ state: 'visible', timeout: 5000 })
    console.log('Step 1: non-document files are visible in the file tree')

    // A code file opens in the generic editor, highlighted.
    await page.getByText('script.py', { exact: true }).first().click()
    const editor = page.locator('[data-testid="code-editor"]')
    await editor.waitFor({ state: 'visible', timeout: 10000 })
    await page.getByText('def hello', { exact: false }).first().waitFor({ state: 'visible', timeout: 5000 })
    const hasHighlight = await page.evaluate(() => !!document.querySelector('[data-testid="code-editor"] .cm-content [class*="ͼ"]'))
    console.log(`Step 2: script.py opened in generic editor (syntax token spans present: ${hasHighlight})`)

    // A plain-text file opens fine too (no language match, still readable).
    await page.getByText('notes.txt', { exact: true }).first().click()
    await page.getByText('plain text notes', { exact: false }).first().waitFor({ state: 'visible', timeout: 5000 })
    console.log('Step 3: notes.txt opened as plain text')

    // A binary file shows an error instead of garbage.
    await page.getByText('photo.png', { exact: true }).first().click()
    await page.getByText(/Can.t open photo\.png/).first().waitFor({ state: 'visible', timeout: 5000 })
    console.log('Step 4: photo.png shows an open error instead of binary garbage')

    // Cmd+J: focus starts in the main area (we just clicked a tree item, but
    // the viewer/editor is what should end up focused); toggle into the
    // terminal, then back.
    await page.getByText('script.py', { exact: true }).first().click()
    await page.locator('[data-testid="code-editor"]').waitFor({ state: 'visible', timeout: 10000 })
    await page.locator('[data-testid="code-editor"]').click().catch(() => {})
    await page.waitForTimeout(300)
    await page.keyboard.press('Meta+J')
    await page.waitForTimeout(400)
    const focusedAfterFirst = await page.evaluate(() => !!document.activeElement?.closest('.xterm'))
    assert.ok(focusedAfterFirst, 'Cmd+J from main area did not focus the terminal')
    console.log('Step 5: Cmd+J focused the terminal')

    await page.keyboard.press('Meta+J')
    await page.waitForTimeout(400)
    const focusedAfterSecond = await page.evaluate(() => !!document.activeElement?.closest('.xterm'))
    assert.ok(!focusedAfterSecond, 'Cmd+J from terminal did not move focus back to the main area')
    const inEditor = await page.evaluate(() => !!document.activeElement?.closest('.cm-content'))
    assert.ok(inEditor, 'Cmd+J back from the terminal did not put the cursor in the editor')
    console.log('Step 6: Cmd+J toggled focus back to the main area')

    await page.screenshot({ path: path.join(artifactsDir, 'open-any-file.png') })
    console.log('\n✓ open-any-file e2e passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'open-any-file-failure.png'), fullPage: true }).catch(() => {})
    }
    throw error
  } finally {
    if (app) {
      await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    }
    fs.rmSync(rootDir, { recursive: true, force: true })
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
