// E2E: images in markdown notes.
//
// Pasting an image into a note saves it into the library's single root-level
// attachments/ folder and inserts a library-root link (![](/attachments/…)),
// so the link survives the note moving. A second paste never overwrites the
// first. Dropping an image file keeps its name (made link-safe). The preview
// renders root links, and plain relative links resolve from the note's folder.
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

// 1×1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

// Paste (or drop) a canvas-drawn PNG into the editor, the way the OS delivers it.
async function sendImage(page, kind, name) {
  await page.evaluate(async ({ kind, name }) => {
    const c = document.createElement('canvas')
    c.width = 40; c.height = 30
    const g = c.getContext('2d'); g.fillStyle = '#c33'; g.fillRect(0, 0, 40, 30)
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'))
    const dt = new DataTransfer()
    dt.items.add(new File([blob], name, { type: 'image/png' }))
    const target = document.querySelector('.cm-content')
    if (kind === 'paste') {
      target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    } else {
      const r = target.getBoundingClientRect()
      target.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, clientX: r.left + 5, clientY: r.bottom - 5, bubbles: true, cancelable: true }))
    }
  }, { kind, name })
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-mdimg-'))
  fs.mkdirSync(path.join(rootDir, 'notes', 'deep'), { recursive: true })
  fs.mkdirSync(path.join(rootDir, 'pics'))
  fs.writeFileSync(path.join(rootDir, 'pics', 'existing.png'), PNG)
  const notePath = path.join(rootDir, 'notes', 'deep', 'note.md')
  fs.writeFileSync(notePath, '# Note\n\nHand-written relative link:\n\n![](../../pics/existing.png)\n\n')
  const attachments = path.join(rootDir, 'attachments')
  const appDir = path.resolve(__dirname, '..')
  fs.mkdirSync(path.join(appDir, 'test-results'), { recursive: true })

  let app
  let page
  try {
    app = await electron.launch({
      cwd: appDir, args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir },
    })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByText('notes', { exact: true }).first().click()
    await page.getByText('deep', { exact: true }).first().click()
    await page.getByText('note.md', { exact: true }).first().click()
    await page.locator('.cm-content').first().waitFor({ timeout: 10000 })
    await page.locator('.cm-content').first().click()
    await page.keyboard.press('Meta+ArrowDown')

    // Paste a screenshot (clipboard files are named "image.png")
    await sendImage(page, 'paste', 'image.png')
    await waitFor(() => fs.existsSync(attachments) && fs.readdirSync(attachments).length === 1, 'pasted image saved')
    const first = fs.readdirSync(attachments)[0]
    assert.match(first, /^pasted-\d{4}-\d{2}-\d{2}-\d{6}\.png$/)
    await waitFor(async () => (await page.locator('.cm-content').first().innerText()).includes(`![](/attachments/${first})`), 'link inserted')
    await waitFor(() => fs.readFileSync(notePath, 'utf-8').includes(`![](/attachments/${first})`), 'link autosaved')
    console.log(`Step 1: paste saved attachments/${first} at the library root and linked it as /attachments/…`)

    // Same second, same name: the second paste must not overwrite the first
    await sendImage(page, 'paste', 'image.png')
    await waitFor(() => fs.readdirSync(attachments).length === 2, 'second paste saved separately')
    console.log(`Step 2: a second paste got its own file (${fs.readdirSync(attachments).join(', ')})`)

    // Drop keeps the file's own name, link-safe
    await sendImage(page, 'drop', 'My Diagram.png')
    await waitFor(() => fs.existsSync(path.join(attachments, 'My-Diagram.png')), 'dropped image saved by name')
    await waitFor(() => fs.readFileSync(notePath, 'utf-8').includes('![](/attachments/My-Diagram.png)'), 'drop link autosaved')
    console.log('Step 3: a dropped "My Diagram.png" saved as attachments/My-Diagram.png')

    // Preview renders every image: root links and the hand-written relative one
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    const imgs = page.locator('.reading-prose img')
    await waitFor(async () => (await imgs.count()) === 4, 'four images in preview')
    await waitFor(async () => (await imgs.evaluateAll((els) => els.filter((e) => e.complete && e.naturalWidth > 0).length)) === 4, 'all images loaded')
    const srcs = await imgs.evaluateAll((els) => els.map((e) => e.getAttribute('src')))
    assert.ok(srcs.some((s) => s.endsWith('/pics/existing.png')), 'relative link not resolved from the note folder')
    assert.ok(srcs.filter((s) => s.includes('/attachments/')).length === 3)
    console.log('Step 4: preview shows all four images (three /attachments/ links + one note-relative link)')

    console.log('\n✓ md-image-paste e2e passed!')
  } catch (err) {
    if (page) await page.screenshot({ path: path.join(appDir, 'test-results', 'md-image-paste-failure.png') }).catch(() => {})
    throw err
  } finally {
    if (app) await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    fs.rmSync(rootDir, { recursive: true, force: true })
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
