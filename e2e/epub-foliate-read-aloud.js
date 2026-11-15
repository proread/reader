// E2E: read-aloud in the reader frame (epub.engine = foliate).
//
// Listening reads the book block by block from what is on screen, marks the
// word being spoken in the book, carries on into the next chapter (skipping
// an image-only page), and stops at the end. Next / Stop work from the bar.
//
// No API key or network: the speech cache is seeded with silent audio and
// word timings for every passage, which is exactly what a second listen uses.
//
// Run after `npx electron-vite build`:  node e2e/epub-foliate-read-aloud.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const assert = require('node:assert/strict')
const JSZip = require('jszip')
const { pathToFileURL } = require('node:url')
const { _electron: electron } = require('playwright')
const { sectionFrames, waitForSection, userDataWithFoliate, sleep, shutdown } = require('./helpers/reader-frames')

const APP = path.resolve(__dirname, '..')

const PASSAGES = [
  'Chapter One',
  'First paragraph of the first chapter, with emphasis inside it.',
  'Second paragraph ends the chapter.',
  // (an image-only page sits here in the spine)
  'Chapter Two',
  'The second chapter has one paragraph, and then the book is over.',
]

const xhtml = (title, body) => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${title}</title></head><body>${body}</body></html>`

async function buildBook(file) {
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
  zip.file('META-INF/container.xml', `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`)
  zip.file('OEBPS/content.opf', `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:read-aloud-e2e</dc:identifier><dc:title>Read Aloud Book</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="plate" href="plate.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/><item id="img" href="plate.png" media-type="image/png"/></manifest>
<spine><itemref idref="c1"/><itemref idref="plate"/><itemref idref="c2"/></spine></package>`)
  zip.file('OEBPS/nav.xhtml', xhtml('Contents', '<nav epub:type="toc"><ol><li><a href="c1.xhtml">Chapter One</a></li><li><a href="c2.xhtml">Chapter Two</a></li></ol></nav>'))
  zip.file('OEBPS/c1.xhtml', xhtml('One', `<h1>Chapter One</h1>\n<p>First paragraph of the first\n   chapter, with <em>emphasis</em> inside it.</p>\n<p>Second paragraph ends the chapter.</p>`))
  zip.file('OEBPS/plate.xhtml', xhtml('Plate', '<div><img src="plate.png" alt=""/></div>'))
  zip.file('OEBPS/c2.xhtml', xhtml('Two', `<h1>Chapter Two</h1><p>The second chapter has one paragraph, and then the book is over.</p>`))
  zip.file('OEBPS/plate.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'))
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }))
}

/** About a second and a half of silence as MPEG-1 Layer III frames. */
function silentMp3(frames = 60) {
  const frame = Buffer.alloc(417) // 128 kbps, 44.1 kHz: 417 bytes a frame, ~26 ms
  frame[0] = 0xff; frame[1] = 0xfb; frame[2] = 0x90; frame[3] = 0x00
  return Buffer.concat(Array.from({ length: frames }, () => frame))
}

/** Three timed words per passage: the first, one from the middle, and the last. */
function timingsFor(text) {
  const words = []
  const re = /[\p{L}\p{N}']+/gu
  for (let m = re.exec(text); m; m = re.exec(text)) words.push({ word: m[0], text_offset: m.index })
  const preferred = words.find((w) => w.word === 'emphasis')
  const picks = words.length <= 3 ? words : [words[0], preferred || words[Math.floor(words.length / 2)], words[words.length - 1]]
  const slot = 1.5 / picks.length
  return picks.map((w, i) => ({ ...w, start: i * slot, end: (i + 1) * slot }))
}

function seedCache(rootDir, docHash) {
  const dir = path.join(rootDir, '.proread', 'tts', docHash)
  fs.mkdirSync(dir, { recursive: true })
  for (const text of PASSAGES) {
    // Same key the app derives: voice | pitch | text (src/main/tts-unreal.ts).
    const stem = crypto.createHash('sha1').update(`Scarlett|1|${text}`).digest('hex').slice(0, 20)
    fs.writeFileSync(path.join(dir, `${stem}.mp3`), silentMp3())
    fs.writeFileSync(path.join(dir, `${stem}.json`), JSON.stringify(timingsFor(text)))
  }
  // Any key satisfies the "is one configured" check; a cache hit never uses it.
  fs.writeFileSync(path.join(rootDir, '.proread', 'unrealspeech.key'), 'e2e-cache-only')
}

/** The word currently marked in the book, or null. */
async function spokenWord(page) {
  for (const f of await sectionFrames(page)) {
    try {
      const word = await f.evaluate(() => {
        const h = CSS.highlights && CSS.highlights.get('proread-spoken')
        if (!h) return null
        const [range] = [...h]
        return range ? range.toString() : null
      })
      if (word) return word
    } catch { /* frame went away between chapters */ }
  }
  return null
}

async function main() {
  const core = await import(pathToFileURL(path.join(APP, 'resources', 'sidecar-core.mjs')).href)
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-foliate-aloud-'))
  const book = path.join(rootDir, 'aloud.epub')
  await buildBook(book)
  seedCache(rootDir, core.fileHash(fs, crypto, book))
  const userData = userDataWithFoliate()

  const app = await electron.launch({
    cwd: APP, args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1400, height: 900 })
    await page.getByText('aloud.epub', { exact: true }).first().click()
    await page.locator('[data-testid="foliate-epub-view"][data-status="ready"]').waitFor({ state: 'visible', timeout: 30000 })
    await waitForSection(page, (t) => /Chapter One/.test(t))

    // ---- 1. Listen: every passage in order, words marked in the book ---------
    // The book is not indexed-dependent: listening starts straight away.
    await page.getByTestId('speech-toggle-button').click()
    await page.getByTestId('speech-bar').waitFor({ state: 'visible', timeout: 10000 })
    const heard = [] // { passage, words: Set }
    const t0 = Date.now()
    while (Date.now() - t0 < 40000) {
      if ((await page.getByTestId('speech-bar').count()) === 0) break
      const passage = ((await page.getByTestId('speech-passage').innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim()
      const word = await spokenWord(page)
      if (passage) {
        let entry = heard[heard.length - 1]
        if (!entry || entry.passage !== passage) { entry = { passage, words: [] }; heard.push(entry) }
        if (word && !entry.words.includes(word)) entry.words.push(word)
      }
      await sleep(60)
    }
    assert.equal(await page.getByTestId('speech-bar').count(), 0, 'reading stops by itself at the end of the book')
    assert.deepEqual(heard.map((h) => h.passage), PASSAGES, 'every passage is read once, in order, across the chapter break; the image-only page is skipped')
    for (const h of heard) {
      const expected = timingsFor(h.passage).map((w) => w.word)
      assert.ok(h.words.length >= 1, `a word was marked in the book while "${h.passage}" was read`)
      for (const w of h.words) assert.ok(expected.includes(w), `marked "${w}" is a word of "${h.passage}" (expected one of ${expected.join(', ')})`)
      // Marked in speaking order.
      const order = h.words.map((w) => expected.indexOf(w))
      assert.deepEqual(order, [...order].sort((a, b) => a - b), `words of "${h.passage}" were marked in order`)
    }
    assert.ok(heard[1].words.includes('emphasis'), 'a word inside inline markup is marked')
    assert.equal(await spokenWord(page), null, 'the mark is cleared when reading ends')
    await waitForSection(page, (t) => /Chapter Two/.test(t))
    console.log('1. reads every block in order, marks the spoken word, crosses into the next chapter, skips the image page, stops at the end')

    // ---- 2. Next skips ahead; Stop ends it and clears the mark ---------------
    await page.getByTestId('epub-toc-toggle').click()
    await page.getByTestId('epub-toc-item').filter({ hasText: 'Chapter One' }).click()
    await waitForSection(page, (t) => /Chapter One/.test(t))
    await page.keyboard.press('Escape')
    await page.getByTestId('speech-toggle-button').click()
    await page.getByTestId('speech-bar').waitFor({ state: 'visible', timeout: 10000 })
    const passageNow = async () => ((await page.getByTestId('speech-passage').innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim()
    await page.waitForFunction((want) => (document.querySelector('[data-testid="speech-passage"]')?.textContent || '').replace(/\s+/g, ' ').trim() === want, PASSAGES[0], { timeout: 10000 })
    await page.getByTestId('speech-next').click()
    await page.waitForFunction((want) => (document.querySelector('[data-testid="speech-passage"]')?.textContent || '').replace(/\s+/g, ' ').trim() === want, PASSAGES[1], { timeout: 4000 })
    await page.getByTestId('speech-next').click()
    await page.waitForFunction((want) => (document.querySelector('[data-testid="speech-passage"]')?.textContent || '').replace(/\s+/g, ' ').trim() === want, PASSAGES[2], { timeout: 4000 })
    await page.getByTestId('speech-prev').click()
    await page.waitForFunction((want) => (document.querySelector('[data-testid="speech-passage"]')?.textContent || '').replace(/\s+/g, ' ').trim() === want, PASSAGES[1], { timeout: 4000 })
    assert.equal(await passageNow(), PASSAGES[1])
    await page.getByTestId('speech-stop').click()
    await page.getByTestId('speech-bar').waitFor({ state: 'detached', timeout: 5000 })
    await sleep(300)
    assert.equal(await spokenWord(page), null, 'Stop clears the mark')
    console.log('2. Next and Previous move between passages; Stop ends reading and clears the mark')

    console.log('\nPASS epub-foliate-read-aloud')
  } catch (err) {
    console.error(err)
    process.exitCode = 1
  } finally {
    await shutdown(app)
    fs.rmSync(rootDir, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
