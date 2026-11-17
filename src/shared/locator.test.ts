import { describe, it, expect } from 'vitest'
import {
  LINK_CITE_SOURCE, LINK_CITE_TOKEN_SOURCE, SIDECAR_CITE_SOURCE, linkCiteRegex, parseLinkCite, parseSidecarCite, formatCite,
} from './cite'
import {
  serializeLocator, parseLocator, coerceLocator, toSidecarLocator, fromAnnotation, fromBlock,
  normalizeForMatch, matchKey, findQuote, contextAround, type Locator,
  findQuoteLoose,
  longestPartial,
  matchKeyOnly,
} from './locator'

const HASH = '0123456789abcdef'

describe('citation link grammar', () => {
  // The literal every call site carried before they shared one definition.
  const BEFORE = String.raw`\[cite:([a-f0-9]+):((?:b-[0-9a-f]{10}(?:~\d+)?|(?:pdf|epub|html|youtube)-block-\d+|zoom-original-p-\d+))\]`

  it('is exactly the grammar the terminal, editor and markdown used before', () => {
    expect(LINK_CITE_SOURCE).toBe(BEFORE)
    expect(new RegExp(LINK_CITE_TOKEN_SOURCE).source).toBe(new RegExp(BEFORE.replace('([a-f0-9]+)', '[a-f0-9]+').replace(':((?:b-', ':(?:b-').replace(/\)\)\\\]$/, ')\\]')).source)
  })

  it('parses every live scheme and round-trips', () => {
    for (const block of ['b-0123456789', 'b-0123456789~3', 'pdf-block-12', 'epub-block-15', 'html-block-2', 'youtube-block-40', 'zoom-original-p-42']) {
      const token = formatCite(HASH, block)
      expect(parseLinkCite(token)).toEqual({ hash: HASH, blockId: block })
      expect([...`see ${token}.`.matchAll(linkCiteRegex())].map((m) => [m[1], m[2]])).toEqual([[HASH, block]])
    }
  })

  it('does not link malformed tokens or ids that resolve to no passage', () => {
    for (const bad of ['[cite:XYZ:b-0123456789]', '[cite:abc:b-012345678]', '[cite:abc:mobi-block-1]', '[cite:abc:region]', '[cite:abc:quote]', '[cite:abc:]', 'cite:abc:pdf-block-1']) {
      expect(parseLinkCite(bad), bad).toBeNull()
    }
  })

  it('token source has no capture groups, so split() keeps tokens whole', () => {
    const parts = `a ${formatCite(HASH, 'pdf-block-1')} b`.split(new RegExp(`(${LINK_CITE_TOKEN_SOURCE})`))
    expect(parts).toEqual(['a ', formatCite(HASH, 'pdf-block-1'), ' b'])
  })
})

describe('sidecar id grammar', () => {
  it('accepts stored ids the link grammar does not: region, quote, future schemes', () => {
    for (const id of ['region', 'quote', 'b-0123456789~2', 'zoom-original-p-1', 'some_new.scheme-9']) {
      expect(parseSidecarCite(`> q\n${formatCite(HASH, id)}`)).toEqual({ hash: HASH, blockId: id })
    }
    expect(new RegExp(SIDECAR_CITE_SOURCE).test('[cite:nothex:region]')).toBe(false)
  })
})

describe('Locator', () => {
  const full: Locator = { progression: 0.25, blockHint: 'b-0123456789', cfi: 'epubcfi(/6/4!/4/2)', href: 'text/ch1.xhtml', quote: { suffix: ' after', exact: 'the passage', prefix: 'before ' }, docHash: HASH }

  it('serializes with a stable key order regardless of construction order', () => {
    const s = serializeLocator(full)
    expect(s).toBe(`{"docHash":"${HASH}","quote":{"exact":"the passage","prefix":"before ","suffix":" after"},"href":"text/ch1.xhtml","cfi":"epubcfi(/6/4!/4/2)","blockHint":"b-0123456789","progression":0.25}`)
    expect(serializeLocator(parseLocator(s)!)).toBe(s)
  })

  it('omits empty fields', () => {
    expect(serializeLocator({ docHash: HASH, quote: { exact: 'x', prefix: '' }, href: '' })).toBe(`{"docHash":"${HASH}","quote":{"exact":"x"}}`)
  })

  it('rejects or cleans untrusted input', () => {
    expect(parseLocator('not json')).toBeNull()
    expect(parseLocator('{"docHash":"a"}')).toBeNull()
    expect(coerceLocator({ docHash: HASH, quote: { exact: 5 } })).toBeNull()
    expect(coerceLocator({ docHash: HASH, quote: { exact: 'q', prefix: 7 }, href: {}, progression: 9, evil: '<script>' })).toEqual({ docHash: HASH, quote: { exact: 'q' }, progression: 1 })
  })

  it('converts to and from the sidecar form', () => {
    expect(toSidecarLocator(full)).toEqual({ href: 'text/ch1.xhtml', cfi: 'epubcfi(/6/4!/4/2)', prefix: 'before ', suffix: ' after' })
    expect(toSidecarLocator({ docHash: HASH, quote: { exact: 'q' } })).toBeUndefined()
    expect(fromAnnotation(HASH, { quote: 'the passage', cite: { blockId: 'b-0123456789' }, locator: toSidecarLocator(full) })).toEqual({ ...full, progression: undefined })
    expect(fromBlock(HASH, { blockId: 'zoom-original-p-4', text: 'block text' }, 'ch2.xhtml')).toEqual({ docHash: HASH, quote: { exact: 'block text' }, blockHint: 'zoom-original-p-4', href: 'ch2.xhtml' })
  })
})

describe('quote matching', () => {
  it('normalizeForMatch unifies typography and drops whitespace', () => {
    expect(normalizeForMatch('“It’s” — a  test…­')).toBe('"It\'s"-atest...')
  })

  it('matchKey keeps letters and digits and maps back to source offsets', () => {
    const { key, map } = matchKey('A — “b”, 2!')
    expect(key).toBe('Ab2')
    expect(map).toEqual([0, 5, 9])
    expect(matchKey('ﬁre').key).toBe('fire') // ligature expands
  })

  it('finds a quote despite different whitespace, punctuation and markers', () => {
    const text = 'Intro.\n\n  The “quick”   brown fox* jumps\nover — the lazy dog.  Outro.'
    const hit = findQuote(text, { exact: 'The "quick" brown fox jumps over-the lazy dog.' })!
    expect(text.slice(hit.start, hit.end)).toBe('The “quick”   brown fox* jumps\nover — the lazy dog')
  })

  it('index text with newlines between blocks matches DOM text with none', () => {
    const dom = 'First block ends here.Second block starts here.'
    const hit = findQuote(dom, { exact: 'ends here.\nSecond block' })!
    expect(dom.slice(hit.start, hit.end)).toBe('ends here.Second block')
  })

  it('uses prefix and suffix to pick among repeated phrases; earliest when there is no context', () => {
    const text = 'alpha the same sentence beta. gamma the same sentence delta. epsilon the same sentence zeta.'
    const second = findQuote(text, { exact: 'the same sentence', prefix: 'gamma ', suffix: ' delta' })!
    expect(text.slice(second.start - 6, second.end + 6)).toBe('gamma the same sentence delta')
    const third = findQuote(text, { exact: 'the same sentence', suffix: ' zeta' })!
    expect(text.slice(third.start, third.end + 5)).toBe('the same sentence zeta')
    expect(findQuote(text, { exact: 'the same sentence' })!.start).toBe(text.indexOf('the same sentence'))
  })

  it('returns null for text that is not there or has no letters', () => {
    expect(findQuote('some text', { exact: 'absent words' })).toBeNull()
    expect(findQuote('some text', { exact: '— … —' })).toBeNull()
  })

  it('handles astral characters at the end of a match', () => {
    const text = 'see 𝒳 here'
    const hit = findQuote(text, { exact: '𝒳' })
    // NFKC folds the math letter to X; the match must cover the whole pair.
    expect(hit && text.slice(hit.start, hit.end)).toBe('𝒳')
  })

  it('contextAround takes bounded text on both sides', () => {
    const text = 'x'.repeat(50) + 'QUOTE' + 'y'.repeat(50)
    const c = contextAround(text, 50, 55)
    expect(c.prefix).toBe('x'.repeat(32))
    expect(c.suffix).toBe('y'.repeat(32))
  })
})

describe('partial quote matching', () => {
  // A highlight made on a rendering that put the book's blocks in a different
  // order: the quote runs "…it contains." straight into the next definition,
  // but in the book a term sits between them.
  const book = 'A logical document entity and the resources it contains. EPUB Container. The ZIP-based packaging and distribution format for EPUB Publications.'
  const quote = 'A logical document entity and the resources it contains. The ZIP-based packaging'

  it('the whole quote is not there, so findQuote says no', () => {
    expect(findQuote(book, { exact: quote })).toBeNull()
  })

  it('findQuoteLoose settles for the longest opening run', () => {
    const hit = findQuoteLoose(book, { exact: quote })!
    expect(hit.partial).toBe(true)
    expect(book.slice(hit.start, hit.end)).toBe('A logical document entity and the resources it contains')
  })

  it('or the longest closing run, when that is the longer part', () => {
    const q = 'not in the book. The ZIP-based packaging and distribution format for EPUB Publications'
    const hit = findQuoteLoose(book, { exact: q })!
    expect(hit.partial).toBe(true)
    expect(book.slice(hit.start, hit.end)).toBe('The ZIP-based packaging and distribution format for EPUB Publications')
  })

  it('an exact match is reported as exact', () => {
    const hit = findQuoteLoose(book, { exact: 'The ZIP-based packaging' })!
    expect(hit.partial).toBe(false)
    expect(book.slice(hit.start, hit.end)).toBe('The ZIP-based packaging')
  })

  it('a short coincidental run is not a match', () => {
    // Only "the resources" (12 letters) is shared: below the floor.
    expect(findQuoteLoose(book, { exact: 'the resources of another edition entirely, nothing else in common' })).toBeNull()
    expect(longestPartial(matchKeyOnly(book), matchKeyOnly('the resources of another edition entirely'))).toBeNull()
  })

  it('text that is nowhere is still nowhere', () => {
    expect(findQuoteLoose(book, { exact: 'This passage was highlighted in an older edition and is not here.' })).toBeNull()
  })

  it('longestPartial reports where the run is and which part of the needle it is', () => {
    const hay = matchKeyOnly(book)
    const needle = matchKeyOnly(quote)
    const hit = longestPartial(hay, needle)!
    expect(hit.from).toBe(0)
    expect(hit.length).toBe(matchKeyOnly('A logical document entity and the resources it contains').length)
    expect(hay.slice(hit.at, hit.at + hit.length)).toBe(needle.slice(0, hit.length))
  })
})
