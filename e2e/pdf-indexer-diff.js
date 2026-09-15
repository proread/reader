// Compares the pdf.js indexer against a PyMuPDF baseline over a real corpus.
//
// PyMuPDF is no longer part of the app (AGPL, and it needed a python3 that had
// it installed), so the baseline script is not in the tree. To re-run this,
// point PYMUPDF_BASELINE at a checkout of the old scripts/index_pdf.py:
//   git show 82b05a06:local-reader/scripts/index_pdf.py > /tmp/index_pdf.py
//   PYMUPDF_BASELINE=/tmp/index_pdf.py node e2e/pdf-indexer-diff.js
// Exact block-for-block parity is impossible (different grouping algorithms),
// so this measures what actually matters downstream: is the same text present,
// on the same pages, with usable bboxes.
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

const norm = (s) => (s || '').replace(/\s+/g, '').toLowerCase()

function corpus(limit) {
  // No default: the diff harness runs against a user-supplied corpus only,
  // so the repo's tests never depend on anyone's personal library.
  const dir = process.env.PDF_CORPUS
  if (!dir) throw new Error('set PDF_CORPUS to a folder of PDFs to diff against')
  const out = []
  const walk = (d, depth) => {
    if (depth > 3 || out.length >= limit) return
    let entries = []
    try { entries = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (out.length >= limit) return
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p, depth + 1)
      else if (/\.pdf$/i.test(e.name) && !e.name.startsWith('.')) out.push(p)
    }
  }
  walk(dir, 0)
  return out
}

async function main() {
  const baseline = process.env.PYMUPDF_BASELINE
  if (!baseline || !fs.existsSync(baseline)) {
    console.log('PYMUPDF_BASELINE not set or missing — nothing to compare against. See the header of this file.')
    return
  }
  const limit = parseInt(process.env.PDF_LIMIT || '12', 10)
  const files = corpus(limit)
  if (!files.length) throw new Error('no PDFs found')

  const { indexPdf } = await import('../out/main/pdf-indexer.mjs')
  const rows = []

  for (const file of files) {
    const name = path.basename(file).slice(0, 46)
    const pyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfdiff-py-'))
    const jsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfdiff-js-'))
    try {
      let pyBlocks
      const t0 = Date.now()
      try {
        execFileSync('python3', [baseline, pyRoot, file],
          { encoding: 'utf-8', timeout: 300000 })
      } catch (e) {
        rows.push({ name, skip: 'python failed: ' + String(e.message).slice(0, 40) })
        continue
      }
      const pyMs = Date.now() - t0
      const pyDir = path.join(pyRoot, '.proread', 'indexes')
      const pyHash = fs.readdirSync(pyDir)[0]
      pyBlocks = JSON.parse(fs.readFileSync(path.join(pyDir, pyHash, 'blocks.json'), 'utf-8'))

      const t1 = Date.now()
      await indexPdf(jsRoot, file)
      const jsMs = Date.now() - t1
      const jsDir = path.join(jsRoot, '.proread', 'indexes')
      const jsHash = fs.readdirSync(jsDir)[0]
      const jsBlocks = JSON.parse(fs.readFileSync(path.join(jsDir, jsHash, 'blocks.json'), 'utf-8'))

      // PyMuPDF is not ground truth — on some files it garbles rotated or
      // multi-column text that pdf.js reads correctly. So measure fidelity
      // order-independently (does the same *text* come out?) and report
      // grouping agreement in both directions rather than scoring one as
      // correct.
      const pyAll = norm(pyBlocks.map((b) => b.text).join(''))
      const jsAll = norm(jsBlocks.map((b) => b.text).join(''))

      // Word-bag per page: catches genuinely dropped or invented text.
      const words = (blocks) => {
        const m = new Map()
        for (const b of blocks) {
          for (const w of String(b.text).toLowerCase().match(/[a-z0-9]{3,}/g) || []) {
            const k = b.page + '\u0000' + w
            m.set(k, (m.get(k) || 0) + 1)
          }
        }
        return m
      }
      const pw = words(pyBlocks), jw = words(jsBlocks)
      let missing = 0, pyTotal = 0
      for (const [k, n] of pw) { pyTotal += n; missing += Math.max(0, n - (jw.get(k) || 0)) }
      let extra = 0
      for (const [k, n] of jw) extra += Math.max(0, n - (pw.get(k) || 0))
      const fidelity = pyTotal ? (1 - missing / pyTotal) : 1

      // Grouping agreement, both directions: is each side's block text found
      // intact on the matching page of the other?
      const pageText = (blocks) => {
        const m = new Map()
        for (const b of blocks) m.set(b.page, (m.get(b.page) || '') + norm(b.text))
        return m
      }
      const jsByPage = pageText(jsBlocks), pyByPage = pageText(pyBlocks)
      const intact = (blocks, other) => {
        let found = 0, checked = 0
        for (const b of blocks) {
          const needle = norm(b.text).slice(0, 60)
          if (needle.length < 25) continue
          checked++
          if ((other.get(b.page) || '').includes(needle)) found++
        }
        return checked ? found / checked : 1
      }
      const pyInJs = intact(pyBlocks, jsByPage)
      const jsInPy = intact(jsBlocks, pyByPage)

      // Do the boxes actually land in the same place? This is what decides
      // whether a citation highlights the right region of the page.
      let iouSum = 0, iouN = 0, centerSum = 0, hRatioSum = 0, wRatioSum = 0
      const jsOnPage = new Map()
      for (const b of jsBlocks) {
        if (!jsOnPage.has(b.page)) jsOnPage.set(b.page, [])
        jsOnPage.get(b.page).push(b)
      }
      for (const pb of pyBlocks) {
        const needle = norm(pb.text)
        if (needle.length < 40 || !pb.bbox) continue
        // Only compare blocks with identical text: if one side merged an
        // extra line, a lower overlap is correct, not a geometry error.
        const match = (jsOnPage.get(pb.page) || []).find((jb) => jb.bbox && norm(jb.text) === needle)
        if (!match) continue
        iouSum += iou(pb.bbox, match.bbox)
        iouN++
        const pc = [pb.bbox[0] + pb.bbox[2] / 2, pb.bbox[1] + pb.bbox[3] / 2]
        const mc = [match.bbox[0] + match.bbox[2] / 2, match.bbox[1] + match.bbox[3] / 2]
        centerSum += Math.hypot(pc[0] - mc[0], pc[1] - mc[1])
        hRatioSum += match.bbox[3] / Math.max(1e-6, pb.bbox[3])
        wRatioSum += match.bbox[2] / Math.max(1e-6, pb.bbox[2])
      }
      const bboxIoU = iouN ? iouSum / iouN : null

      const nullBbox = jsBlocks.filter((b) => !b.bbox).length
      const badBbox = jsBlocks.filter((b) => b.bbox && b.bbox.some((v) => v < -0.02 || v > 1.05)).length

      rows.push({
        name, pyN: pyBlocks.length, jsN: jsBlocks.length,
        fidelity: (fidelity * 100).toFixed(2),
        missing, extra,
        charRatio: ((jsAll.length / Math.max(1, pyAll.length)) * 100).toFixed(1),
        pyInJs: (pyInJs * 100).toFixed(1),
        iou: bboxIoU === null ? 'n/a' : (bboxIoU * 100).toFixed(1),
        iouN,
        centerErr: iouN ? (centerSum / iouN * 100).toFixed(2) : '0',
        hRatio: iouN ? (hRatioSum / iouN).toFixed(2) : '0',
        wRatio: iouN ? (wRatioSum / iouN).toFixed(2) : '0',
        jsInPy: (jsInPy * 100).toFixed(1),
        nullBbox, badBbox,
        pySec: (pyMs / 1000).toFixed(1), jsSec: (jsMs / 1000).toFixed(1),
      })
    } catch (err) {
      rows.push({ name, skip: 'js failed: ' + String(err.message).slice(0, 60) })
    } finally {
      fs.rmSync(pyRoot, { recursive: true, force: true })
      fs.rmSync(jsRoot, { recursive: true, force: true })
    }
    const r = rows[rows.length - 1]
    console.log(r.skip
      ? `${r.name.padEnd(46)} SKIP ${r.skip}`
      : `${r.name.padEnd(46)} py=${String(r.pyN).padStart(5)} js=${String(r.jsN).padStart(5)} words=${String(r.fidelity).padStart(6)}% (miss ${r.missing}) py⊂js=${String(r.pyInJs).padStart(5)}% js⊂py=${String(r.jsInPy).padStart(5)}% bboxIoU=${String(r.iou).padStart(5)}%(n=${r.iouN}) bad-bbox=${r.badBbox} ${r.pySec}s→${r.jsSec}s`)
  }

  const ok = rows.filter((r) => !r.skip)
  if (ok.length) {
    const avg = (f) => (ok.reduce((s, r) => s + parseFloat(r[f]), 0) / ok.length).toFixed(1)
    console.log(`\n${ok.length} files`)
    console.log(`  word fidelity (pdf.js keeps PyMuPDF's words): ${avg('fidelity')}%  — total missing ${ok.reduce((s,r)=>s+r.missing,0)}, extra ${ok.reduce((s,r)=>s+r.extra,0)}`)
    const iouRows = ok.filter((r) => r.iou !== 'n/a')
    if (iouRows.length) {
      const wN = iouRows.reduce((s, r) => s + r.iouN, 0)
      const wSum = iouRows.reduce((s, r) => s + parseFloat(r.iou) * r.iouN, 0)
      const wAvg = (f) => (iouRows.reduce((s, r) => s + parseFloat(r[f]) * r.iouN, 0) / wN).toFixed(2)
      console.log(`  bbox on identical-text blocks: ${(wSum / wN).toFixed(1)}% IoU over ${wN} blocks`)
      console.log(`    center offset ${wAvg('centerErr')}% of page, height ratio ${wAvg('hRatio')}x, width ratio ${wAvg('wRatio')}x`)
    }
    console.log(`  grouping agreement: PyMuPDF blocks intact in pdf.js ${avg('pyInJs')}%, pdf.js blocks intact in PyMuPDF ${avg('jsInPy')}%`)
    console.log(`total time: PyMuPDF ${ok.reduce((s,r)=>s+ +r.pySec,0).toFixed(1)}s vs pdf.js ${ok.reduce((s,r)=>s+ +r.jsSec,0).toFixed(1)}s`)
    console.log(`bbox out of range: ${ok.reduce((s,r)=>s+r.badBbox,0)}, null: ${ok.reduce((s,r)=>s+r.nullBbox,0)}`)
  }
}

function jsByPageEarly(jsBlocks, page) {
  let s = ''
  for (const b of jsBlocks) if (b.page === page) s += norm(b.text)
  return s
}

// Boxes are [x, y, w, h] as fractions of the page.
function iou(a, b) {
  const ax1 = a[0] + a[2], ay1 = a[1] + a[3]
  const bx1 = b[0] + b[2], by1 = b[1] + b[3]
  const ix = Math.max(0, Math.min(ax1, bx1) - Math.max(a[0], b[0]))
  const iy = Math.max(0, Math.min(ay1, by1) - Math.max(a[1], b[1]))
  const inter = ix * iy
  const union = a[2] * a[3] + b[2] * b[3] - inter
  return union > 0 ? inter / union : 0
}

// Fraction of `a`'s content present in `b`, sampled in windows so a single
// reordering doesn't read as total loss.
function containedFraction(a, b) {
  const W = 40
  let hit = 0, total = 0
  for (let i = 0; i + W <= a.length; i += W) {
    total++
    if (b.includes(a.slice(i, i + W))) hit++
  }
  return total ? hit / total : 1
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1) })
