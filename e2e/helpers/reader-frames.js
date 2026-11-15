// Reaching into the EPUB reader frame from Playwright.
//
// The reader page (proread-reader://app/reader.html) is a cross-origin iframe
// in the app window. Book sections are blob: iframes inside foliate's CLOSED
// shadow roots, so no selector can reach them — but page.frames() lists every
// frame regardless. These helpers find the reader page and the section
// documents, and tell the main view's sections from a note card's.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const readerFrame = (page) => page.frames().find((f) => f.url().startsWith('proread-reader://app/reader.html'))

/** Which foliate view a section frame belongs to: 'main' or 'note'. */
async function kindOf(frame) {
  try {
    return await frame.evaluate(() => {
      let node = window.frameElement
      for (let i = 0; i < 8 && node; i++) {
        const root = node.getRootNode()
        node = root && root.host ? root.host : null
        if (node && node.localName === 'foliate-view') return node.parentElement && node.parentElement.id === 'note-card' ? 'note' : 'main'
      }
      return 'unknown'
    })
  } catch {
    return 'gone'
  }
}

async function sectionFrames(page, kind = 'main') {
  const out = []
  for (const f of page.frames()) {
    if (!f.url().startsWith('blob:proread-reader://')) continue
    if ((await kindOf(f)) === kind) out.push(f)
  }
  return out
}

/** Wait for a section document of the given kind whose text satisfies `test`. */
async function waitForSection(page, test = () => true, { kind = 'main', timeout = 15000 } = {}) {
  const t0 = Date.now()
  let last = ''
  while (Date.now() - t0 < timeout) {
    for (const f of await sectionFrames(page, kind)) {
      try {
        last = await f.evaluate(() => document.body ? document.body.innerText : '')
        if (test(last)) return f
      } catch { /* frame navigated away; retry */ }
    }
    await sleep(100)
  }
  throw new Error(`no ${kind} section matched within ${timeout}ms; last text: ${JSON.stringify(last.slice(0, 160))}`)
}

/** The text currently at the top of the reading viewport (what the reader sees first). */
async function visibleText(page) {
  const reader = readerFrame(page)
  return reader.evaluate(() => {
    const view = document.querySelector('body > foliate-view')
    const range = view && view.lastLocation && view.lastLocation.range
    return range ? range.toString().replace(/\s+/g, ' ').trim().slice(0, 200) : ''
  })
}

/**
 * A fresh, empty user-data dir, so a test never reads or writes the real
 * app's settings. Pass it as LOCAL_READER_E2E_USER_DATA. `settings` is
 * written to settings.json when given.
 */
function freshUserData(settings) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-e2e-userdata-'))
  if (settings) fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(settings, null, 2))
  return dir
}

/**
 * Close the app and make sure its process is gone. close() can hang (and an
 * instance that lingers keeps later launches from opening a window), so it is
 * given a few seconds and then the process is killed.
 */
async function shutdown(app) {
  if (!app) return
  let proc = null
  try { proc = app.process() } catch { /* already gone */ }
  await Promise.race([app.close().catch(() => {}), sleep(6000)])
  try { if (proc && proc.exitCode === null) proc.kill('SIGKILL') } catch { /* already gone */ }
}

module.exports = { readerFrame, sectionFrames, waitForSection, visibleText, freshUserData, sleep, shutdown }
