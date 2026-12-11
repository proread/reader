// E2E: the security boundaries hold.
//
// 1. A navigation the app window didn't ask for (here a look-alike of the dev
//    server, http://localhost.example.invalid/) never replaces the app: it is
//    refused and handed to the real browser.
// 2. An HTML page in the library (shown as a sandboxed artifact) can't read
//    other library files through proread-file:// to send them anywhere.
// 3. proread-file:// follows symlinks before checking the path: a link
//    inside a library to a file outside it is refused.
// 4. Ask / Quick Explain never type into a plain shell (where document text
//    would run as a command): with no agent running, nothing is typed and
//    the app says to start one.
//
// Run after `npx electron-vite build`:  node e2e/security.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { _electron: electron } = require('playwright')
const { freshUserData, sleep, shutdown } = require('./helpers/reader-frames')

const APP = path.resolve(__dirname, '..')

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-security-'))
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-security-outside-'))
  fs.writeFileSync(path.join(rootDir, 'secret.md'), 'TOP SECRET NOTE\n')
  fs.writeFileSync(path.join(outside, 'id_rsa'), 'PRIVATE KEY\n')
  fs.symlinkSync(path.join(outside, 'id_rsa'), path.join(rootDir, 'linked-key'))
  fs.writeFileSync(path.join(rootDir, 'note.md'), '# Note\n\nA passage long enough to select and send to the agent.\n')
  const secretUrl = 'proread-file://local' + path.join(rootDir, 'secret.md').split('/').map(encodeURIComponent).join('/')
  fs.writeFileSync(path.join(rootDir, 'page.html'), `<!doctype html><html><head><title>t</title></head><body><p id="out">pending</p><script>
    fetch(${JSON.stringify(secretUrl)}).then((r) => r.text()).then((t) => { document.getElementById('out').textContent = 'LEAKED ' + t })
      .catch(() => { document.getElementById('out').textContent = 'BLOCKED' })
  </script></body></html>`)

  const userData = freshUserData()
  const app = await electron.launch({
    cwd: APP, args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
  })
  let page
  try {
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1400, height: 900 })
    await page.getByText('note.md', { exact: true }).first().waitFor({ timeout: 15000 })
    // Record what would open in the real browser instead of opening it.
    await app.evaluate(({ shell }) => { globalThis.__opened = []; shell.openExternal = async (u) => { globalThis.__opened.push(u) } })

    // ---- 2. An artifact can't read library files ----------------------------------
    await page.getByText('page.html', { exact: true }).first().click()
    let result = ''
    const t0 = Date.now()
    while (Date.now() - t0 < 10000 && !/LEAKED|BLOCKED/.test(result)) {
      for (const f of page.frames()) {
        const t = await f.evaluate(() => document.getElementById('out')?.textContent || '').catch(() => '')
        if (t) result = t
      }
      await sleep(200)
    }
    assert.equal(result, 'BLOCKED', `the page's fetch of a library file: ${result || '(no result)'}`)
    console.log('2. an HTML page in the library cannot fetch other library files')

    // ---- 3. Symlinks out of the library are refused --------------------------------
    const status = (p) => page.evaluate((u) => fetch(u).then((r) => r.status, () => 'error'), 'proread-file://local' + p.split('/').map(encodeURIComponent).join('/'))
    assert.equal(await status(path.join(rootDir, 'secret.md')), 200, 'a library file is served to the app')
    assert.equal(await status(path.join(rootDir, 'linked-key')), 403, 'a symlink to a file outside is refused')
    assert.equal(await status(path.join(outside, 'id_rsa')), 403, 'a file outside is refused')
    console.log('3. proread-file serves library files to the app, but not a symlink pointing outside')

    // ---- 4. Nothing is typed into a plain shell -------------------------------------
    await page.locator('[data-terminal-panel] .xterm').first().click()
    await sleep(1500)
    await page.keyboard.type('echo ready')
    await page.keyboard.press('Enter')
    await sleep(500)
    await page.getByText('note.md', { exact: true }).first().click()
    await page.getByRole('button', { name: 'Preview', exact: true }).click().catch(() => {})
    const p = page.locator('.reading-prose p', { hasText: 'A passage long enough' }).first()
    await p.waitFor({ timeout: 5000 })
    const b = await p.boundingBox()
    await page.mouse.move(b.x + 4, b.y + b.height / 2)
    await page.mouse.down()
    await page.mouse.move(b.x + 260, b.y + b.height / 2, { steps: 8 })
    await page.mouse.up()
    await page.locator('#selection-ask-menu button', { hasText: 'Quick Explain' }).click()
    await page.getByText('Start an agent first').first().waitFor({ timeout: 5000 })
    await sleep(800)
    const term = await page.evaluate(() => (document.querySelector('[data-terminal-panel] .xterm-rows')?.textContent || '').replace(/\s+/g, ''))
    assert.ok(!term.includes('Brieflyexplain'), 'the prompt was not typed into the shell')
    console.log('4. with only a shell running, Quick Explain types nothing and says to start an agent')

    // ---- 1 (run last: Playwright then waits on the refused navigation). A look-alike of the dev server doesn't replace the app ---------------
    const appUrl = page.url()
    await page.evaluate(() => { location.href = 'http://localhost.example.invalid/' })
    await sleep(1500)
    assert.equal(page.url(), appUrl, 'the app page is still loaded')
    assert.equal(await page.evaluate(() => typeof window.electronAPI), 'object', 'and still has its bridge')
    const opened = await app.evaluate(() => globalThis.__opened)
    assert.ok(opened.includes('http://localhost.example.invalid/'), `handed to the browser instead: ${JSON.stringify(opened)}`)
    console.log('1. a look-alike localhost navigation is refused (sent to the browser, the app stays)')

    console.log('\nPASS security')
  } catch (err) {
    console.error(err)
    if (page) await page.screenshot({ path: path.join(APP, 'test-results', 'security-failure.png') }).catch(() => {})
    process.exitCode = 1
  } finally {
    await shutdown(app)
    fs.rmSync(rootDir, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
}

main().then(() => process.exit(process.exitCode || 0))
