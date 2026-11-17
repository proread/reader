// @vitest-environment happy-dom
//
// Which section a highlight belongs to. Drawing and selection need a real
// layout engine and are covered in Chromium by e2e/epub-foliate-highlights.js.
import { describe, expect, test } from 'vitest'
import { AnnotationLayer, findSection, findSectionPartial } from './annotations'
import { matchKeyOnly } from '../../../shared/locator'

const sections = [
  'Chapter one. The same sentence appears in more than one chapter.',
  'Chapter two. The same sentence appears in more than one chapter. Only here: a lantern.',
  'Chapter three. Nothing shared.',
].map(matchKeyOnly)
const keyOf = (i: number): string => sections[i]

describe('findSection', () => {
  test('finds the only section containing the quote', async () => {
    expect(await findSection(matchKeyOnly('Only here: a lantern'), 3, [], keyOf)).toBe(1)
  })

  test('ignores punctuation and spacing differences', async () => {
    expect(await findSection(matchKeyOnly('Only   here — a “lantern”!'), 3, [], keyOf)).toBe(1)
  })

  test('without a hint, a repeated quote lands in the first section in reading order', async () => {
    expect(await findSection(matchKeyOnly('The same sentence appears'), 3, [], keyOf)).toBe(0)
  })

  test('a hint that contains the quote wins over reading order', async () => {
    expect(await findSection(matchKeyOnly('The same sentence appears'), 3, [1], keyOf)).toBe(1)
  })

  test('a stale hint is not trusted: the quote is the authority', async () => {
    expect(await findSection(matchKeyOnly('Only here: a lantern'), 3, [2], keyOf)).toBe(1)
  })

  test('out-of-range hints are skipped', async () => {
    expect(await findSection(matchKeyOnly('Nothing shared'), 3, [-1, 99], keyOf)).toBe(2)
  })

  test('a quote that is nowhere in the book is unplaced', async () => {
    expect(await findSection(matchKeyOnly('This text is from another edition'), 3, [0, 1], keyOf)).toBe(-1)
  })

  test('a quote with no letters or digits is unplaced', async () => {
    expect(await findSection(matchKeyOnly('— … —'), 3, [], keyOf)).toBe(-1)
  })

  test('hinted sections are read before any other section', async () => {
    const read: number[] = []
    await findSection(matchKeyOnly('Nothing shared'), 3, [2], (i) => { read.push(i); return sections[i] })
    expect(read).toEqual([2])
  })
})

describe('AnnotationLayer.idOf', () => {
  test('recovers the highlight id from an overlay key', () => {
    expect(AnnotationLayer.idOf('ann:ab12cd')).toBe('ab12cd')
  })
  test('ignores keys that belong to something else (search results)', () => {
    expect(AnnotationLayer.idOf('foliate-search:epubcfi(/6/2)')).toBeNull()
  })
})

describe('findSectionPartial', () => {
  const glossary = [
    'Chapter one. Nothing relevant in this chapter at all.',
    'A logical document entity and the resources it contains. EPUB Container. The ZIP-based packaging format.',
    'Another chapter that mentions the resources it contains in passing.',
  ].map(matchKeyOnly)
  const key = (i: number): string => glossary[i]
  // Runs from one definition straight into the next; the book has a term between.
  const needle = matchKeyOnly('entity and the resources it contains. The ZIP-based packaging format.')

  test('a quote no section contains whole has no exact section', async () => {
    expect(await findSection(needle, 3, [], key)).toBe(-1)
  })

  test('goes to the section holding the longest run of it', async () => {
    expect(await findSectionPartial(needle, 3, [], key)).toBe(1)
  })

  test('a hinted section wins a tie, not a shorter run', async () => {
    // Section 2 only has "the resources it contains" — shorter than section 1's run.
    expect(await findSectionPartial(needle, 3, [2], key)).toBe(1)
  })

  test('nothing long enough anywhere: unplaced', async () => {
    expect(await findSectionPartial(matchKeyOnly('Text from an edition this book never was.'), 3, [], key)).toBe(-1)
  })
})
