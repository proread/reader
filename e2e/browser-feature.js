// E2E: embedded browser — command palette opens it, WebContentsView attaches,
// session uses a Chrome UA (no Electron token), persistent partition, and
// real navigation works.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-browser-'))
  fs.writeFileSync(path.join(rootDir, 'readme.md'), '# fixture\n')
  const appDir = path.resolve(__dirname, '..')
  const artifactsDir = path.join(appDir, 'test-results')
  fs.mkdirSync(artifactsDir, { recursive: true })

  let app
  let page
  try {
    app = await electron.launch({
      cwd: appDir,
      args: ['.'],
      env: {
        ...process.env,
        LOCAL_READER_E2E: '1',
        LOCAL_READER_E2E_ROOT_DIR: rootDir
      }
    })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    // Wait for workspace to load (file tree shows the fixture file)
    await page.getByText('readme.md', { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 })

    // Open command palette and pick "Open Browser".
    // (App checks e.key === 'p' lowercase; Playwright's Meta+Shift+P sends 'P',
    // so dispatch the event directly.)
    await page.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', metaKey: true, shiftKey: true, bubbles: true }))
    })
    const item = page.getByText('Open Browser', { exact: true }).first()
    await item.waitFor({ state: 'visible', timeout: 10000 })
    await item.click()
    console.log('Step 1: Open Browser invoked from palette')

    // Browser chrome (URL bar) should appear
    const urlInput = page.locator('input[spellcheck="false"]').first()
    await urlInput.waitFor({ state: 'visible', timeout: 10000 })
    console.log('Step 2: browser chrome rendered')

    // Main-process assertions: view attached, UA sanitized, partition persistent
    const info = await app.evaluate(async ({ BrowserWindow, session }) => {
      const win = BrowserWindow.getAllWindows()[0]
      const children = win.contentView.children.length
      const ses = session.fromPartition('persist:browsing')
      const ua = ses.getUserAgent()
      return { children, ua, persistent: ses.isPersistent() }
    })
    assert.ok(info.children >= 1, `Expected WebContentsView attached, children=${info.children}`)
    assert.ok(!/Electron/i.test(info.ua), `UA still contains Electron token: ${info.ua}`)
    assert.ok(!/Proread/i.test(info.ua), `UA still contains app token: ${info.ua}`)
    assert.ok(
      /\(KHTML, like Gecko\) Chrome\/[\d.]+ (Mobile )?Safari\/[\d.]+$/.test(info.ua),
      `UA does not look like clean Chrome: ${info.ua}`
    )
    assert.ok(info.persistent, 'browsing session partition is not persistent')
    console.log(`Step 3: view attached, UA ok: ${info.ua}`)

    // Navigate to a real site via the URL bar and confirm load + nav-state
    await urlInput.click()
    await urlInput.fill('https://www.google.com')
    await page.keyboard.press('Enter')
    // Poll the main process until the browsing webContents finishes loading
    const loaded = await app.evaluate(async ({ webContents }) => {
      const deadline = Date.now() + 20000
      while (Date.now() < deadline) {
        const wc = webContents
          .getAllWebContents()
          .find((w) => w.getURL().includes('google.com'))
        if (wc && !wc.isLoading()) return { url: wc.getURL(), title: wc.getTitle() }
        await new Promise((r) => setTimeout(r, 500))
      }
      return null
    })
    assert.ok(loaded, 'No webContents loaded google.com')
    console.log(`Step 4: navigated to ${loaded.url} (title: ${loaded.title})`)
    await page.screenshot({ path: path.join(artifactsDir, 'browser-01-loaded.png') })

    // Google sign-in page should not show the "browser not secure" interstitial.
    const signin = await app.evaluate(async ({ webContents }) => {
      const all = webContents.getAllWebContents()
      const wc = all.find((w) => w.getURL().includes('google.com'))
      if (!wc) return null
      await wc.loadURL('https://accounts.google.com/signin')
      await new Promise((r) => setTimeout(r, 4000))
      const text = await wc.executeJavaScript('document.body.innerText.slice(0, 4000)')
      return { url: wc.getURL(), text }
    })
    assert.ok(signin, 'Could not load accounts.google.com')
    const blocked = /couldn.t sign you in|browser or app may not be secure/i.test(signin.text)
    assert.ok(!blocked, `Google shows insecure-browser interstitial:\n${signin.text.slice(0, 500)}`)
    const hasSignin = /sign in|email or phone|create account/i.test(signin.text)
    assert.ok(hasSignin, `Sign-in form not detected on ${signin.url}:\n${signin.text.slice(0, 500)}`)
    console.log('Step 5: Google sign-in form loads without insecure-browser block')

    console.log('\n✓ Browser feature e2e passed!')
  } catch (error) {
    if (page) {
      await page
        .screenshot({ path: path.join(artifactsDir, 'browser-failure.png'), fullPage: true })
        .catch(() => {})
    }
    throw error
  } finally {
    // app.close() can hang while the detached browsing webContents shuts down;
    // don't let it wedge the test runner.
    if (app) {
      await Promise.race([
        app.close().catch(() => {}),
        new Promise((r) => setTimeout(r, 5000))
      ])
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
