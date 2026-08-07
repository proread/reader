// E2E: the markdown editor — loading, citation links, autosave, external edits.
//
// None of this was covered while the editor was Monaco, which made replacing it
// a leap of faith. Autosave in particular is silent when it breaks: an editor
// that stops saving looks exactly like one that works, until the file is
// reopened.
//
// Text is entered with insertText rather than keyboard.type. CodeMirror builds
// text from `beforeinput` on its contenteditable, and synthetic key events do
// not produce input there — press('X') inserts nothing while insertText
// inserts everything. Command keys (Mod+S, Escape) do arrive as keydown, so
// those are exercised with press.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-editor-'))
  const notePath = path.join(rootDir, 'note.md')
  const original = '# Note\n\nA line with a citation [cite:abc123def4567890:pdf-block-3] in it.\n'
  fs.writeFileSync(notePath, original)

  let app
  try {
    app = await electron.launch({
      cwd: path.resolve(__dirname, '..'), args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir },
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByText('note.md', { exact: true }).first().click()
    await page.getByTestId('code-editor').waitFor({ state: 'visible', timeout: 15000 })

    // The pane mounts once before the file has loaded and again after, so wait
    // for the editor that is actually holding the file.
    await page.waitForFunction(
      () => (document.querySelector('.cm-content')?.textContent || '').includes('A line with a citation'),
      undefined, { timeout: 15000 }
    )
    console.log('Step 1: editor opened with the file loaded')

    // Citations are marked up so they read as links and can be Cmd+clicked.
    await page.locator('.md-cite-token').first().waitFor({ state: 'visible', timeout: 10000 })
    assert.match(await page.locator('.md-cite-token').first().innerText(), /^\[cite:/,
      'citation decoration covers the wrong text')
    console.log('Step 2: citation tokens are marked up')

    // Editing reaches the file with no explicit save.
    await page.locator('.cm-content').click()
    await page.waitForTimeout(400)
    await page.keyboard.press('End')
    await page.keyboard.insertText('\n\nTyped by the test.')

    const deadline = Date.now() + 15000
    let saved = ''
    while (Date.now() < deadline) {
      saved = fs.readFileSync(notePath, 'utf-8')
      if (saved.includes('Typed by the test.')) break
      await new Promise((r) => setTimeout(r, 250))
    }
    assert.match(saved, /Typed by the test\./, 'autosave never wrote the edit to disk')
    assert.match(saved, /A line with a citation/, 'autosave clobbered the rest of the file')
    console.log('Step 3: edits autosave without an explicit save')

    // An agent editing the file behind the app shows up in the editor.
    fs.writeFileSync(notePath, saved + '\nAppended by an agent.\n')
    await page.waitForFunction(
      () => (document.querySelector('.cm-content')?.textContent || '').includes('Appended by an agent'),
      undefined, { timeout: 15000 }
    )
    console.log('Step 4: external edits appear in the editor')

    // ⌘S is a command key, so it does arrive through keydown.
    await page.locator('.cm-content').click()
    await page.keyboard.press('End')
    await page.keyboard.insertText(' saved-now')
    await page.keyboard.press('Meta+s')
    await page.waitForTimeout(600)
    assert.match(fs.readFileSync(notePath, 'utf-8'), /saved-now/, '⌘S did not save')
    console.log('Step 5: ⌘S saves immediately')

    console.log('\n✓ Markdown editor passed!')
  } finally {
    if (app) await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    fs.rmSync(rootDir, { recursive: true, force: true })
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1) })
