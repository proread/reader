// Ground truth about an EPUB, read straight from the archive (no app code):
// what its table of contents says, whether it is fixed-layout, and one
// internal link whose landing can be checked. The scorecard compares what
// each engine shows against this.
const fs = require('node:fs')
const path = require('node:path')
const JSZip = require('jszip')
const cheerio = require('cheerio')

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim()
const resolveHref = (base, href) => path.posix.normalize(path.posix.join(path.posix.dirname(base), decodeURIComponent(href)))

/**
 * A recognisable run of text from a single text node at a link target: the
 * first node inside the target element (or, for an empty anchor, after it)
 * with at least 12 non-space characters; up to 32 characters of it.
 */
function firstTextAt($, el) {
  const snippet = (node) => {
    const text = clean(node.data)
    return text.replace(/\s/g, '').length >= 12 ? text.slice(0, 32) : null
  }
  const inside = (node) => {
    if (node.type === 'text') return snippet(node)
    for (const child of node.children || []) {
      const hit = inside(child)
      if (hit) return hit
    }
    return null
  }
  const own = inside(el)
  if (own) return own
  // An empty anchor: the text that follows it in the document.
  let node = el
  for (let guard = 0; guard < 400 && node; guard++) {
    while (node && !node.next) node = node.parent
    if (!node) break
    node = node.next
    const hit = inside(node)
    if (hit) return hit
  }
  return null
}

async function epubFacts(file) {
  const zip = await JSZip.loadAsync(fs.readFileSync(file))
  const read = async (name) => (zip.file(name) ? zip.file(name).async('string') : null)
  const container = await read('META-INF/container.xml')
  const opfPath = /full-path="([^"]+)"/.exec(container || '')?.[1]
  if (!opfPath) throw new Error('no package document')
  const $opf = cheerio.load(await read(opfPath), { xmlMode: true })
  const items = new Map()
  $opf('manifest > item, manifest > opf\\:item').each((_, el) => {
    const $el = $opf(el)
    items.set($el.attr('id'), { href: resolveHref(opfPath, $el.attr('href') || ''), type: $el.attr('media-type') || '', props: $el.attr('properties') || '' })
  })
  const spine = []
  $opf('spine > itemref, spine > opf\\:itemref').each((_, el) => {
    const item = items.get($opf(el).attr('idref'))
    if (item) spine.push(item.href)
  })
  const fixedLayout = /rendition:layout[^>]*>\s*pre-paginated/.test($opf.xml())

  // --- table of contents: the nav document, else the NCX --------------------
  const toc = []
  const navItem = [...items.values()].find((i) => /\bnav\b/.test(i.props))
  const ncxItem = [...items.values()].find((i) => i.type === 'application/x-dtbncx+xml')
  if (navItem) {
    const $ = cheerio.load(await read(navItem.href), { xmlMode: true })
    const nav = $('nav').filter((_, el) => /\btoc\b/.test($(el).attr('epub:type') || '')).first()
    const walk = ($ol, depth) => {
      $ol.children('li').each((_, li) => {
        const $li = $(li)
        const $a = $li.children('a, span').first()
        const href = $a.attr('href')
        toc.push({ label: clean($a.text()), depth, href: href ? resolveHref(navItem.href, href.split('#')[0]) + (href.includes('#') ? '#' + href.split('#')[1] : '') : null })
        const $sub = $li.children('ol').first()
        if ($sub.length) walk($sub, depth + 1)
      })
    }
    walk((nav.length ? nav : $('nav').first()).children('ol').first(), 0)
  } else if (ncxItem) {
    const $ = cheerio.load(await read(ncxItem.href), { xmlMode: true })
    const walk = ($parent, depth) => {
      $parent.children('navPoint').each((_, np) => {
        const $np = $(np)
        const src = $np.children('content').attr('src') || ''
        toc.push({ label: clean($np.children('navLabel').text()), depth, href: src ? resolveHref(ncxItem.href, src.split('#')[0]) + (src.includes('#') ? '#' + src.split('#')[1] : '') : null })
        walk($np, depth + 1)
      })
    }
    walk($('navMap').first(), 0)
  }

  // --- one internal link with a fragment, and the text it should land on -----
  let linkProbe = null
  for (const href of spine.slice(0, 40)) {
    const source = await read(href)
    if (!source) continue
    const $ = cheerio.load(source, { xmlMode: true })
    const candidates = $('body a[href]').toArray()
    const sourceText = clean($('body').text())
    for (const a of candidates) {
      const raw = $(a).attr('href') || ''
      if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || !raw.includes('#')) continue
      if (/noteref/.test($(a).attr('epub:type') || '')) continue
      const [p, frag] = raw.split('#')
      const target = p ? resolveHref(href, p) : href
      if (!spine.includes(target) || !frag) continue
      const targetSource = target === href ? source : await read(target)
      if (!targetSource) continue
      const $t = cheerio.load(targetSource, { xmlMode: true })
      const el = $t(`[id="${frag.replace(/"/g, '')}"]`).first()
      if (!el.length) continue
      // Text at the target, taken from ONE text node (the first with enough
      // to recognise, in or after the target element) so that "is it on
      // screen" can be answered by finding that node.
      const text = firstTextAt($t, el.get(0))
      if (!text || !clean($(a).text())) continue
      // A link from a page that already shows the target's text (a contents
      // page repeating its headings) cannot tell landing from staying put.
      if (target !== href && sourceText.includes(text)) continue
      linkProbe = { from: href, linkText: clean($(a).text()).slice(0, 80), rawHref: raw, target, fragment: frag, targetText: text }
      break
    }
    if (linkProbe) break
  }

  return { opfPath, spine, fixedLayout, toc, tocDepth: toc.reduce((d, t) => Math.max(d, t.depth + 1), 0), linkProbe }
}

module.exports = { epubFacts }

if (require.main === module) {
  epubFacts(process.argv[2]).then((f) => console.log(JSON.stringify({ ...f, spine: f.spine.length, toc: f.toc.slice(0, 8), tocCount: f.toc.length }, null, 2)))
}
