/**
 * Keep markdown ordered lists numbered 1, 2, 3… as the user edits — on
 * typing, deleting, pasting, moving lines, and vim commands alike (Obsidian
 * behavior). CodeMirror's markdown keymap only continues numbering on Enter
 * and never repairs a list after a deletion.
 *
 * Runs as a transaction filter, so the renumbering lands in the SAME
 * transaction as the edit: one undo reverts both. Only user edits trigger it.
 * Content replaced from disk (an agent's write, a file reload) is tagged with
 * `externalDocChange` and left exactly as written, as are undo/redo.
 *
 * Scope is deliberately local: only the list block(s) touching the changed
 * lines are renumbered, each nesting level separately. A block containing a
 * code fence is left alone.
 *
 * Start number: a level continues from its first item's number unless the
 * edit itself moved/deleted/pasted over that first item's number — then the
 * list keeps the start it had BEFORE the edit (deleting item 1 of 1,2,3
 * gives 1,2 — not 2,3; a list deliberately starting at 5 stays at 5). Typing
 * a number by hand is always respected, so a list can still be started at 5.
 * Nested levels always restart at 1 (an indented run that kept counting from
 * its parent — 4, then 5, 6, 7 underneath — is the classic mistake), again
 * unless the user is typing the number.
 */
import { Annotation, EditorState, type ChangeSet, type Text, type Transaction, type ChangeSpec } from '@codemirror/state'

/** Tag programmatic whole-buffer replacements so they are never renumbered. */
export const externalDocChange = Annotation.define<boolean>()

const ORDERED = /^(\s*)(\d{1,9})([.)])(?=\s|$)/
const BULLET = /^(\s*)[-*+](?=\s|$)/
const FENCE = /^\s*(```|~~~)/

const isBlank = (s: string) => s.trim() === ''
const isItem = (s: string) => ORDERED.test(s) || BULLET.test(s)
const isIndented = (s: string) => /^\s+\S/.test(s)

/** A line that belongs to a list block: an item, or an indented continuation. */
const inList = (s: string) => isItem(s) || isIndented(s)

/** Expand from a list line to its whole block (blank lines allowed between items). */
function blockAround(doc: Text, lineNo: number): [number, number] | null {
  if (!inList(doc.line(lineNo).text)) return null
  const nextListLine = (from: number, step: 1 | -1): number | null => {
    let n = from + step
    while (n >= 1 && n <= doc.lines && isBlank(doc.line(n).text)) n += step
    return n >= 1 && n <= doc.lines && inList(doc.line(n).text) ? n : null
  }
  let start = lineNo
  for (let up = nextListLine(start, -1); up !== null; up = nextListLine(start, -1)) start = up
  let end = lineNo
  for (let down = nextListLine(end, 1); down !== null; down = nextListLine(end, 1)) end = down
  return [start, end]
}

/** The number a list at old-document position `pos` started with, at `indent`. */
function oldStartNumber(oldDoc: Text, pos: number, indent: number): number | null {
  const block = blockAround(oldDoc, oldDoc.lineAt(pos).number)
  if (!block) return null
  for (let n = block[0]; n <= block[1]; n++) {
    const ord = ORDERED.exec(oldDoc.line(n).text)
    if (ord && ord[1].length === indent) return Number(ord[2])
  }
  return null
}

interface EditContext {
  /** Changed ranges in new-document coordinates. */
  ranges: Array<[number, number]>
  /** Typing (not delete/move/paste): a typed number is the user's intent. */
  typing: boolean
  oldDoc: Text
  inverted: ChangeSet
}

function renumberBlock(doc: Text, start: number, end: number, ctx: EditContext): ChangeSpec[] {
  for (let n = start; n <= end; n++) if (FENCE.test(doc.line(n).text)) return []
  const changes: ChangeSpec[] = []
  // One counter per indentation level of ordered lists.
  const stack: { indent: number; next: number }[] = []
  let baseIndent = Infinity
  for (let n = start; n <= end; n++) {
    const m = /^(\s*)(?:\d{1,9}[.)]|[-*+])(?=\s|$)/.exec(doc.line(n).text)
    if (m) baseIndent = Math.min(baseIndent, m[1].length)
  }
  for (let n = start; n <= end; n++) {
    const line = doc.line(n)
    const ord = ORDERED.exec(line.text)
    if (ord) {
      const indent = ord[1].length
      while (stack.length && stack[stack.length - 1].indent > indent) stack.pop()
      const top = stack[stack.length - 1]
      const written = Number(ord[2])
      let expected: number
      if (top && top.indent === indent) {
        expected = top.next
        top.next = expected + 1
      } else {
        // First item of this level. If the edit landed on its number (the
        // item above was deleted, lines were moved or pasted here), keep the
        // list's pre-edit start rather than whatever number floated up.
        const numFrom = line.from + indent
        const numTo = numFrom + ord[2].length
        const hit = ctx.ranges.some(([f, t]) => f <= numTo && t >= line.from)
        expected = written
        if (hit && ctx.typing) {
          // the user is typing this number: respect it
        } else if (indent > baseIndent) {
          expected = 1
        } else if (hit) {
          const prior = oldStartNumber(ctx.oldDoc, ctx.inverted.mapPos(line.from, -1), indent)
          if (prior !== null) expected = prior
        }
        stack.push({ indent, next: expected + 1 })
      }
      if (written !== expected) {
        const from = line.from + indent
        changes.push({ from, to: from + ord[2].length, insert: String(expected) })
      }
      continue
    }
    const bullet = BULLET.exec(line.text)
    if (bullet) {
      // A bullet at the same (or shallower) level ends the ordered run there.
      const indent = bullet[1].length
      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop()
    }
  }
  return changes
}

/** The renumbering needed after `tr`, in new-document coordinates. */
export function listRenumberChanges(tr: Transaction): ChangeSpec[] {
  const doc = tr.newDoc
  const touched = new Set<number>()
  tr.changes.iterChangedRanges((_fA, _tA, fromB, toB) => {
    const a = doc.lineAt(fromB).number
    const b = doc.lineAt(Math.min(toB, doc.length)).number
    // Neighbors too: deleting a whole item leaves the change point on the
    // line after (or before) the gap.
    for (let n = Math.max(1, a - 1); n <= Math.min(doc.lines, b + 1); n++) touched.add(n)
  })
  const ranges: Array<[number, number]> = []
  tr.changes.iterChangedRanges((_fA, _tA, fromB, toB) => { ranges.push([fromB, toB]) })
  const ctx: EditContext = {
    ranges,
    typing: tr.isUserEvent('input.type'),
    oldDoc: tr.startState.doc,
    inverted: tr.changes.invert(tr.startState.doc),
  }
  const changes: ChangeSpec[] = []
  const seenBlocks = new Set<number>()
  for (const n of [...touched].sort((x, y) => x - y)) {
    const block = blockAround(doc, n)
    if (!block || seenBlocks.has(block[0])) continue
    seenBlocks.add(block[0])
    changes.push(...renumberBlock(doc, block[0], block[1], ctx))
  }
  return changes
}

export const renumberOrderedLists = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged) return tr
  if (tr.annotation(externalDocChange)) return tr
  if (tr.isUserEvent('undo') || tr.isUserEvent('redo')) return tr
  const changes = listRenumberChanges(tr)
  if (!changes.length) return tr
  return [tr, { changes, sequential: true }]
})
