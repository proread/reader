// E2E: multiple windows and popouts.
//
// Main windows: each shows one library folder, at most one main window per
// folder — asking for a folder that's already open brings its window forward
// instead (an empty window that asked closes itself). Each has its own
// terminal. New Window (palette / ⌘⇧N) starts empty, not on the last folder.
//
// Popouts: "Move to New Window" (tab context menu, ⌘K O, palette) moves a tab
// into a window attached to the same library — no tree, no terminal — which
// live-reloads with the library, hands "ask the agent" text to its main
// window's terminal, and closes with its main window.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

async function waitFor(pred, what, ms = 15000) {
  const dl = Date.now() + ms
  while (Date.now() < dl) {
    if (await pred()) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`timed out: ${what}`)
}

const termText = (page) => page.evaluate(() => document.querySelector('.xterm-rows')?.textContent || '')

async function runPalette(page, label) {
  await page.getByTitle('Command palette (⌘⇧P)').click()
  await page.getByPlaceholder('Type a command...').fill(label)
  await page.getByText(label, { exact: true }).first().click()
}

async function main() {
  const rootA = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-mwa-'))
  const rootB = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-mwb-'))
  fs.writeFileSync(path.join(rootA, 'alpha.md'), '# Alpha\n\nfirst version of alpha\n')
  fs.writeFileSync(path.join(rootA, 'second.md'), '# Second\n\nsecond note body\n')
  fs.writeFileSync(path.join(rootB, 'bravo.md'), '# Bravo\n\nbravo body\n')
  const appDir = path.resolve(__dirname, '..')
  fs.mkdirSync(path.join(appDir, 'test-results'), { recursive: true })

  let app
  let page = null
  const shots = []
  try {
    app = await electron.launch({
      cwd: appDir, args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootA },
    })
    const win1 = await app.firstWindow()
    page = win1
    shots.push(['win1', win1])
    await win1.waitForLoadState('domcontentloaded')
    await win1.getByText('alpha.md', { exact: true }).first().waitFor({ timeout: 15000 })
    await waitFor(async () => (await win1.title()) === path.basename(rootA), 'window title is the folder name')
    console.log('Step 1: first window opened on folder A (title = folder name)')

    // ---------- A second main window on another folder ----------
    let next = app.waitForEvent('window')
    const r1 = await win1.evaluate((dir) => window.electronAPI.newWindow(dir), rootB)
    assert.deepEqual(r1, { ok: true, focused: false })
    const win2 = await next
    shots.push(['win2', win2])
    await win2.getByText('bravo.md', { exact: true }).first().waitFor({ timeout: 15000 })
    assert.equal(await win2.getByText('alpha.md', { exact: true }).count(), 0, 'window 2 shows folder A')
    assert.equal(await win1.getByText('bravo.md', { exact: true }).count(), 0, 'window 1 shows folder B')
    console.log('Step 2: a second main window shows folder B; the windows are independent')

    // ---------- One main window per folder ----------
    const r2 = await win2.evaluate((dir) => window.electronAPI.newWindow(dir), rootA)
    assert.deepEqual(r2, { ok: true, focused: true }, 'reopening folder A should focus its window')
    assert.equal(app.windows().length, 2, 'a duplicate window opened for folder A')
    // Switching window 2 to folder A from the UI is refused and leaves it on B.
    await win2.getByTitle('Command palette (⌘⇧P)').click()
    await win2.getByPlaceholder('Type a command...').fill('Switch Folder')
    await win2.getByText('Switch Folder', { exact: true }).first().click()
    await win2.getByText(path.basename(rootA), { exact: true }).first().click()
    await win2.getByText('Already open', { exact: true }).first().waitFor({ timeout: 5000 })
    assert.equal(await win2.getByText('bravo.md', { exact: true }).count() > 0, true)
    console.log('Step 3: folder A can\'t open twice — newWindow focuses its window; Switch Folder is refused with a toast')

    // ---------- Terminals are per window ----------
    await waitFor(async () => (await termText(win2)).length > 0, 'window 2 terminal ready', 20000)
    await win2.locator('[data-terminal-panel] .xterm').first().click()
    await win2.keyboard.type("echo WIN2_ONLY'_'MARK\n")
    await waitFor(async () => (await termText(win2)).includes('WIN2_ONLY_MARK'), 'output in window 2 terminal')
    assert.ok(!(await termText(win1)).includes('WIN2_ONLY_MARK'), 'window 2 terminal output leaked into window 1')
    console.log('Step 4: each main window has its own terminal')

    // ---------- New Window starts empty; picking an open folder closes it ----------
    next = app.waitForEvent('window')
    await runPalette(win1, 'New Window')
    const win3 = await next
    await win3.getByText('Open a folder to get started').first().waitFor({ timeout: 15000 })
    console.log('Step 5: New Window opens empty (not on the last folder)')
    const closed3 = new Promise((r) => win3.once('close', r))
    await win3.getByTitle('Command palette (⌘⇧P)').click()
    await win3.getByPlaceholder('Type a command...').fill('Switch Folder')
    await win3.getByText('Switch Folder', { exact: true }).first().click()
    await win3.getByText(path.basename(rootB), { exact: true }).first().click()
    await Promise.race([closed3, new Promise((_, rej) => setTimeout(() => rej(new Error('empty window did not close')), 5000))])
    assert.equal(app.windows().length, 2)
    console.log('Step 6: the empty window asked for folder B (open elsewhere) and closed itself')

    // ---------- Popout via the tab context menu ----------
    await win1.getByText('alpha.md', { exact: true }).first().click()
    await win1.locator('.cm-content').first().waitFor({ timeout: 10000 })
    const tab = win1.locator('[title="' + path.join(rootA, 'alpha.md') + '"]').first()
    await tab.click({ button: 'right' })
    const menu = win1.getByTestId('tab-context-menu')
    await menu.waitFor({ timeout: 5000 })
    assert.match(await menu.innerText(), /Move to New Window\s*⌘K O/, 'menu item shows its key')
    next = app.waitForEvent('window')
    await menu.getByText('Move to New Window').click()
    const pop1 = await next
    shots.push(['pop1', pop1])
    await waitFor(async () => /first version of alpha/.test(await pop1.locator('.cm-content').first().innerText().catch(() => '')), 'popout shows alpha.md')
    assert.equal(await pop1.locator('.xterm').count(), 0, 'popout has a terminal')
    assert.equal(await pop1.getByText('second.md', { exact: true }).count(), 0, 'popout has a file tree')
    // (Only the tab strip: the empty tab's "Continue reading" list also names the file.)
    await waitFor(async () => (await win1.locator('[title="' + path.join(rootA, 'alpha.md') + '"]:not([data-testid="continue-reading-item"])').count()) === 0, 'tab moved out of window 1')
    await waitFor(async () => (await pop1.title()) === `alpha.md — ${path.basename(rootA)}`, 'popout title')
    console.log('Step 7: tab menu "Move to New Window ⌘K O" moved alpha.md into a popout (no tree, no terminal)')

    // ---------- The popout live-reloads with the library ----------
    fs.writeFileSync(path.join(rootA, 'alpha.md'), '# Alpha\n\nsecond version of alpha\n')
    await waitFor(async () => /second version of alpha/.test(await pop1.locator('.cm-content').first().innerText()), 'popout live reload')
    console.log('Step 8: an external edit live-reloaded in the popout')

    // ---------- Ask from a popout lands in the main window's terminal ----------
    await waitFor(async () => (await termText(win1)).length > 0, 'window 1 terminal ready', 20000)
    // Asks only go to an agent, never a plain shell; `cat` stands in for one.
    await win1.locator('[data-terminal-panel] .xterm').first().click()
    await win1.keyboard.type('cat\n')
    await win1.waitForTimeout(500)
    await pop1.evaluate(() => window.electronAPI.parentTerminalWrite('POPOUT_ASK_MARK\r'))
    await waitFor(async () => (await termText(win1)).includes('POPOUT_ASK_MARK'), 'popout text reached window 1 terminal')
    assert.ok(!(await termText(win2)).includes('POPOUT_ASK_MARK'))
    console.log("Step 9: a popout's agent hand-off types into its own main window's terminal")

    // ---------- ⌘K O from the keyboard ----------
    await win1.getByText('second.md', { exact: true }).first().click()
    await win1.locator('.cm-content').first().waitFor({ timeout: 10000 })
    await win1.evaluate(() => (document.activeElement)?.blur())
    next = app.waitForEvent('window')
    await win1.keyboard.press('Meta+K')
    await win1.keyboard.press('o')
    const pop2 = await next
    await waitFor(async () => /second note body/.test(await pop2.locator('.cm-content').first().innerText().catch(() => '')), 'second popout shows second.md')
    console.log('Step 10: ⌘K O moved the active tab into another popout')

    // ---------- Popouts close with their main window ----------
    const popClosed = Promise.all([pop1, pop2].map((p) => new Promise((r) => p.once('close', r))))
    await app.evaluate(({ BrowserWindow }, title) => {
      BrowserWindow.getAllWindows().find((w) => w.webContents.getTitle() === title)?.close()
    }, path.basename(rootA))
    await Promise.race([popClosed, new Promise((_, rej) => setTimeout(() => rej(new Error('popouts outlived their main window')), 5000))])
    page = win2
    await win2.getByText('bravo.md', { exact: true }).first().waitFor({ timeout: 5000 })
    assert.equal(app.windows().length, 1)
    console.log("Step 11: closing folder A's window closed its popouts; folder B's window is unaffected")

    console.log('\n✓ multi-window e2e passed!')
  } catch (err) {
    for (const [name, p] of shots) {
      await p.screenshot({ path: path.join(appDir, 'test-results', `multi-window-${name}-failure.png`) }).catch(() => {})
    }
    throw err
  } finally {
    if (app) await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    fs.rmSync(rootA, { recursive: true, force: true })
    fs.rmSync(rootB, { recursive: true, force: true })
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
