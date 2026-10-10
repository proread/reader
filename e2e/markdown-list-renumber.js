// E2E: numbered markdown lists renumber themselves as the user edits.
//
// Drives the real editor (vim is on by default): `dd` on an item renumbers the
// rest of the list and autosaves; `u` undoes the deletion AND the renumbering
// in one step; and a file an agent writes with its own numbering is shown
// exactly as written (disk reloads are never renumbered).
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

async function waitForFile(file, predicate, what) {
  const deadline = Date.now() + 15000
  let text = ''
  while (Date.now() < deadline) {
    text = fs.readFileSync(file, 'utf-8')
    if (predicate(text)) return text
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`${what}; file is:\n${text}`)
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-renumber-'))
  const notePath = path.join(rootDir, 'list.md')
  fs.writeFileSync(notePath, '# Plan\n\n1. alpha\n2. beta\n3. gamma\n4. delta\n')

  let app
  try {
    app = await electron.launch({
      cwd: path.resolve(__dirname, '..'), args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir },
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByText('list.md', { exact: true }).first().click()
    await page.waitForFunction(
      () => (document.querySelector('.cm-content')?.textContent || '').includes('4. delta'),
      undefined, { timeout: 15000 }
    )

    // Put the cursor on "2. beta" in vim normal mode, then dd.
    await page.locator('.cm-line', { hasText: '2. beta' }).click()
    await page.keyboard.press('Escape')
    await page.keyboard.press('0')
    await page.keyboard.type('dd')
    const afterDelete = await waitForFile(notePath, (t) => !t.includes('beta'), 'dd never reached the file')
    assert.equal(afterDelete, '# Plan\n\n1. alpha\n2. gamma\n3. delta\n')
    console.log('Step 1: vim dd removed an item and the list renumbered (1, 2, 3)')

    await page.keyboard.type('u')
    const afterUndo = await waitForFile(notePath, (t) => t.includes('beta'), 'undo never reached the file')
    assert.equal(afterUndo, '# Plan\n\n1. alpha\n2. beta\n3. gamma\n4. delta\n')
    console.log('Step 2: one undo restored the item and the original numbers')

    // An agent writes its own numbering: shown verbatim, file untouched.
    const agentText = '# Plan\n\n1. alpha\n1. beta\n1. gamma\n'
    fs.writeFileSync(notePath, agentText)
    await page.waitForFunction(
      () => (document.querySelector('.cm-content')?.textContent || '').includes('1. gamma'),
      undefined, { timeout: 15000 }
    )
    await page.waitForTimeout(1500) // longer than the autosave debounce
    assert.equal(fs.readFileSync(notePath, 'utf-8'), agentText, 'a disk reload was renumbered')
    console.log("Step 3: an agent's file is shown exactly as written")

    console.log('\n✓ markdown-list-renumber e2e passed!')
  } finally {
    if (app) await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    fs.rmSync(rootDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
