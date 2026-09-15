// Synthetic EPUB fixture. The e2e suite must not depend on anyone's personal
// ~/Documents/Books: real books made tests flaky (a new book sorting first
// broke epub-highlight-flow when its frontmatter had no <p> chunks) and can't
// ship with the repo.
//
// Shape the tests need:
//  - chapter 1 starts with several long <p>s (>120 chars) so highlight tests
//    always have a selectable paragraph in the FIRST chapter shown
//  - an internal link between chapter files (epub-internal-links)
//  - three spine items so chapter navigation is real
const JSZip = require('jszip')
const fs = require('node:fs')

const P = (n, seed) =>
  `Paragraph ${n}: ${seed} This sentence is deliberately long enough to clear the one-hundred-and-twenty character ` +
  `minimum that the highlight end-to-end tests require before they will select a paragraph as a highlight target.`

const chapter = (title, bodyHtml) => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>${title}</title></head>
<body>
  <h1>${title}</h1>
${bodyHtml}
</body>
</html>
`

const CH1 = chapter('Chapter One: Foundations', `
  <p id="top">${P(1, 'Retrieval systems rank candidate passages by relevance to a query.')}</p>
  <p>${P(2, 'Evaluation uses held-out judgments and reports ranking quality metrics.')}</p>
  <p>${P(3, 'Sparse and dense retrievers trade recall against index size and latency.')}</p>
  <p>See <a href="ch2.xhtml">the second chapter</a> for methods, and one endnote.<sup><a href="ch3.xhtml#note1">1</a></sup></p>
`)

const CH2 = chapter('Chapter Two: Methods', `
  <p>${P(4, 'The method indexes each block of extracted text with a durable identifier.')}</p>
  <p>${P(5, 'Citations refer to blocks by content, so extraction fixes stay local.')}</p>
  <p>Return to <a href="ch1.xhtml#top">the first chapter</a>.</p>
`)

const CH3 = chapter('Chapter Three: Notes', `
  <p>${P(6, 'Results beat the baseline on every benchmark that was reported.')}</p>
  <p id="note1">1. ${P(7, 'This endnote exists so in-book anchor links have a real target.')}</p>
`)

const CONTAINER = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
`

const OPF = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Proread Test Book</dc:title>
    <dc:creator>Proread e2e</dc:creator>
    <dc:language>en</dc:language>
    <dc:identifier id="uid">proread-e2e-fixture-book</dc:identifier>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch3" href="ch3.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
    <itemref idref="ch3"/>
  </spine>
</package>
`

const NCX = `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head><meta name="dtb:uid" content="proread-e2e-fixture-book"/></head>
  <docTitle><text>Proread Test Book</text></docTitle>
  <navMap>
    <navPoint id="n1" playOrder="1"><navLabel><text>Chapter One</text></navLabel><content src="ch1.xhtml"/></navPoint>
    <navPoint id="n2" playOrder="2"><navLabel><text>Chapter Two</text></navLabel><content src="ch2.xhtml"/></navPoint>
    <navPoint id="n3" playOrder="3"><navLabel><text>Chapter Three</text></navLabel><content src="ch3.xhtml"/></navPoint>
  </navMap>
</ncx>
`

/** Write a small valid EPUB to destPath. Returns destPath. */
async function buildEpubFile(destPath) {
  const zip = new JSZip()
  // The EPUB spec requires mimetype first and uncompressed.
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
  zip.file('META-INF/container.xml', CONTAINER)
  zip.file('OEBPS/content.opf', OPF)
  zip.file('OEBPS/toc.ncx', NCX)
  zip.file('OEBPS/ch1.xhtml', CH1)
  zip.file('OEBPS/ch2.xhtml', CH2)
  zip.file('OEBPS/ch3.xhtml', CH3)
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  fs.writeFileSync(destPath, buf)
  return destPath
}

module.exports = { buildEpubFile }
