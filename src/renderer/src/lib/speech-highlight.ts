/**
 * Paints the word currently being spoken into the chapter itself.
 *
 * Uses the CSS Custom Highlight API rather than wrapping the word in an
 * element. Read-aloud moves the highlight several times a second, and the
 * chapter is already fought over by the annotation painter and by React
 * re-applying the chapter HTML — mutating the DOM at that rate would collide
 * with both. A Highlight is just a set of Ranges the renderer draws over the
 * existing text: nothing in the document changes, so nothing can be wiped.
 */

const HIGHLIGHT_NAME = 'proread-speech'

function supported(): boolean {
  return typeof CSS !== 'undefined' && !!(CSS as any).highlights && typeof Highlight !== 'undefined'
}

/**
 * Character positions inside an element, ignoring whitespace — the same
 * normalisation the annotation painter uses, so a passage from the index can
 * be located in rendered HTML whose spacing differs.
 */
function flatten(scope: Element): { flat: string; chars: Array<{ node: Text; offset: number }> } {
  const chars: Array<{ node: Text; offset: number }> = []
  let flat = ''
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT)
  let node: Text | null
  while ((node = walker.nextNode() as Text | null)) {
    const text = node.textContent || ''
    for (let i = 0; i < text.length; i++) {
      if (/\s/.test(text[i])) continue
      flat += text[i].toLowerCase()
      chars.push({ node, offset: i })
    }
  }
  return { flat, chars }
}

/**
 * Highlights `[start, end)` of `passage` where it appears inside `scope`.
 *
 * Offsets arrive as indexes into the text sent for synthesis, which is the
 * index's copy of the passage — not necessarily character-identical to the
 * rendered HTML. Both sides are compared with whitespace removed, and the
 * passage is located within the element first, so an element holding more than
 * the passage still highlights the right words.
 */
export function paintSpokenWord(
  scope: Element,
  passage: string,
  start: number,
  end: number
): boolean {
  if (!supported()) return false

  const squeeze = (s: string) => s.replace(/\s+/g, '').toLowerCase()
  // Where the word sits once whitespace is removed from the passage.
  const wordStart = squeeze(passage.slice(0, start)).length
  const wordEnd = wordStart + squeeze(passage.slice(start, end)).length
  if (wordEnd <= wordStart) return false

  const { flat, chars } = flatten(scope)
  const passageAt = flat.indexOf(squeeze(passage).slice(0, 200))
  const base = passageAt === -1 ? 0 : passageAt

  const slice = chars.slice(base + wordStart, base + wordEnd)
  if (!slice.length) return false

  const range = document.createRange()
  range.setStart(slice[0].node, slice[0].offset)
  range.setEnd(slice[slice.length - 1].node, slice[slice.length - 1].offset + 1)

  ;(CSS as any).highlights.set(HIGHLIGHT_NAME, new Highlight(range))
  return true
}

export function clearSpokenWord(): void {
  if (!supported()) return
  ;(CSS as any).highlights.delete(HIGHLIGHT_NAME)
}

/** Keeps the spoken word on screen without yanking the page on every word. */
export function scrollSpokenWordIntoView(scope: Element, scroller: Element | null): void {
  if (!supported()) return
  const highlight = (CSS as any).highlights.get(HIGHLIGHT_NAME)
  const range: Range | undefined = highlight && [...highlight][0]
  if (!range) return

  const rect = range.getBoundingClientRect()
  if (!rect.height) return
  const bounds = (scroller || scope).getBoundingClientRect()
  // Only when it has actually left the comfortable middle of the viewport.
  const margin = bounds.height * 0.2
  if (rect.top >= bounds.top + margin && rect.bottom <= bounds.bottom - margin) return

  const target = scroller || scope
  if (target instanceof HTMLElement && target.scrollHeight > target.clientHeight) {
    target.scrollTop += rect.top - bounds.top - bounds.height / 3
  }
}
