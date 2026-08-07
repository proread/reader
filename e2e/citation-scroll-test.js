/**
 * Citation scroll test using real Books library.
 * Tests: click citation → click unrelated file → click next citation → repeat
 *
 * Run: node e2e/citation-scroll-test.js
 */
const fs = require('node:fs')
const path = require('node:path')
const { _electron: electron } = require('playwright')

const BOOKS_DIR = path.join(require('os').homedir(), 'Documents', 'Books')
const ATTENTION_HASH = '1111111111111111'

// These match the "attention paper conclusion" chat response citations
const CITATIONS = [
  { hash: ATTENTION_HASH, blockId: 'pdf-block-147', page: 10, label: 'transformer-intro-y49' },
  { hash: ATTENTION_HASH, blockId: 'pdf-block-148', page: 10, label: 'translation-tasks-y54' },
  { hash: ATTENTION_HASH, blockId: 'pdf-block-149', page: 10, label: 'future-directions-y60' },
]

function buildCitationMessage() {
  return [
    'Here\'s the conclusion of the "Attention Is All You Need" paper:',
    `The authors presented the **Transformer** [cite:${ATTENTION_HASH}:pdf-block-147]`,
    '.',
    `**Training efficiency**: The Transformer can be trained significantly faster [cite:${ATTENTION_HASH}:pdf-block-148]`,
    '.',
    `**Future directions**: The authors expressed excitement [cite:${ATTENTION_HASH}:pdf-block-149]`,
  ].join('\n')
}

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms))
}

async function main() {
  const appDir = path.resolve(__dirname, '..')
  const artifactsDir = path.join(appDir, 'test-results', 'scroll-test')
  fs.mkdirSync(artifactsDir, { recursive: true })
  for (const f of fs.readdirSync(artifactsDir)) fs.unlinkSync(path.join(artifactsDir, f))

  const citationMessage = buildCitationMessage()
  console.log('Citation message:\n', citationMessage, '\n')

  let app, page

  try {
    app = await electron.launch({
      cwd: appDir,
      args: ['.'],
      env: {
        ...process.env,
        LOCAL_READER_E2E: '1',
        LOCAL_READER_E2E_ROOT_DIR: BOOKS_DIR,
        LOCAL_READER_E2E_CITATION_MESSAGE: citationMessage
      },
      slowMo: 250
    })

    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    console.log('App launched')

    const firstCiteBtn = page.locator('[data-testid="citation-button"]').first()
    await firstCiteBtn.waitFor({ state: 'visible', timeout: 20000 })

    const allCiteBtns = page.locator('[data-testid="citation-button"]')
    const count = await allCiteBtns.count()
    console.log(`Found ${count} citation buttons\n`)

    await page.screenshot({ path: path.join(artifactsDir, '00-initial.png') })

    for (let i = 0; i < Math.min(count, CITATIONS.length); i++) {
      const cite = CITATIONS[i]

      // Step A: Click citation
      console.log(`--- Citation ${i + 1}: ${cite.label} (page ${cite.page}) ---`)
      const btn = allCiteBtns.nth(i)
      await btn.scrollIntoViewIfNeeded()
      await btn.click()
      await sleep(i === 0 ? 5000 : 3000) // first needs PDF to load

      await page.screenshot({
        path: path.join(artifactsDir, `${String(i + 1).padStart(2, '0')}a-cite-${cite.label}.png`)
      })

      const info = await page.evaluate(() => {
        const pageInput = document.querySelector('[data-testid="pdf-page-input"]')
        const highlight = document.querySelector('[data-testid="pdf-highlight"]')
        let hlInfo = null
        if (highlight) {
          const rect = highlight.getBoundingClientRect()
          hlInfo = {
            page: highlight.getAttribute('data-highlight-page'),
            top: Math.round(rect.top),
            bottom: Math.round(rect.bottom),
            inViewport: rect.top >= 0 && rect.bottom <= window.innerHeight,
          }
        }
        return {
          currentPage: pageInput instanceof HTMLInputElement ? pageInput.value : '?',
          highlight: hlInfo
        }
      })

      console.log(`  Page: ${info.currentPage}, Highlight: ${info.highlight ? `page=${info.highlight.page} top=${info.highlight.top} visible=${info.highlight.inViewport}` : 'NONE'}`)

      // Step B: Click an unrelated file in the sidebar to navigate away
      if (i < CITATIONS.length - 1) {
        console.log('  → Clicking unrelated sidebar file...')
        // Find any PDF in sidebar that isn't attention.pdf
        const sidebarFile = page.locator('text=unrelated_document.pdf').first()
        const exists = await sidebarFile.count() > 0
        if (exists) {
          await sidebarFile.click()
          await sleep(2000)
          await page.screenshot({
            path: path.join(artifactsDir, `${String(i + 1).padStart(2, '0')}b-unrelated-file.png`)
          })
          console.log('  → Opened unrelated file')
        } else {
          console.log('  → Could not find unrelated file, skipping')
        }
      }
    }

    console.log(`\n✓ Done! Screenshots in: ${artifactsDir}`)
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'ERROR.png') }).catch(() => {})
    }
    console.error('Failed:', error.message)
    throw error
  } finally {
    if (app) await app.close().catch(() => {})
  }
}

main().catch(e => { console.error(e); process.exit(1) })
