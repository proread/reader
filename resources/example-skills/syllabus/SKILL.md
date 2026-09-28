---
name: syllabus
description: Create, update, or restyle a living study syllabus — an interactive HTML page in this library whose topics form a prerequisite graph (DAG) and which tracks what's in progress, what was done and when, and what's unblocked next. Use when the user asks to turn notes, a book, a course, or a topic into a syllabus / study plan / curriculum / reading plan; to update, re-plan, or report progress on one; or to show one in a different visual format.
---

# Living syllabus

A syllabus is one self-contained HTML file in the library (e.g.
`study/linear_algebra.html`). Proread renders it as a live page: the user
clicks to advance items, timestamps are recorded, and the file itself holds
the data, in one JSON block:

```html
<script type="application/json" id="proread-state">{ ... }</script>
```

Two layers, deliberately separate:

- **The data is a fixed contract** (schema below). It carries the user's
  history, so it must stay stable no matter how the page looks.
- **The view is yours to design.** Pick a visual format that suits the
  material or what the user asks for. Redesigning a syllabus means rewriting
  the HTML around the state block and carrying the block over unchanged, so
  no progress or history is lost.

`template.html` in this skill's folder is ONE worked example (an outline plus
a Now / Last done / Up next dashboard). Read it for the mechanics (loading
state, saving, timestamps, the frontier, opening sources). Copy it when the
user has no preference; don't treat its look as required.

## The data: schema `proread.syllabus/1`

```json
{
  "schema": "proread.syllabus/1",
  "title": "Linear Algebra",
  "goal": "One sentence: what finishing this gets you.",
  "created": "2026-09-27T10:00:00.000Z",
  "updated": "2026-09-27T10:00:00.000Z",
  "modules": [
    {
      "id": "vectors",
      "title": "Vectors and spaces",
      "why": "Optional: why this module matters.",
      "items": [
        {
          "id": "vectors-1",
          "title": "Ch. 1 — Introduction to vectors",
          "kind": "read",
          "after": [],
          "source": { "path": "/books/strang.pdf", "page": 1, "label": "Strang" },
          "estimate": "2h",
          "status": "todo",
          "startedAt": null,
          "doneAt": null,
          "note": ""
        }
      ]
    }
  ],
  "log": [
    { "at": "2026-09-27T11:02:00.000Z", "item": "vectors-1", "event": "started", "note": "" }
  ]
}
```

Rules:

- **The structure is a DAG.** `after` lists the ids an item depends on, and
  may point to items in any module. Modules are grouping for display only,
  not the dependency structure. No cycles; `after` may only name ids that
  exist. Keep edges meaningful (true prerequisites), not "comes later in the
  book".
- **The frontier is "up next":** `todo` items whose every `after` id is
  `done` or `skipped`. A skip counts as settled, so skipping never strands
  what follows.
- **`id`s are permanent.** Short, readable, unique across the file. Never
  renumber or reuse one; the log and `after` refer to them forever. Array
  order is only a display tiebreak.
- **`status`**: `todo`, `doing`, `done`, or `skipped`; the source of truth
  for the current state. `skipped` items don't count toward progress.
- **Timestamps** are ISO 8601 UTC with milliseconds and `Z`
  (`new Date().toISOString()`). `startedAt` is set when an item first becomes
  `doing` (or `done`, if it skipped `doing`); `doneAt` when it becomes `done`,
  cleared if reopened.
- **`log`** is append-only: events `started`, `done`, `skipped`, `reopened`,
  `note`. Never delete or rewrite entries; this is the record of *when*.
- **`kind`**: prefer `read`, `watch`, `practice`, `write`, `review`,
  `project`.
- **`source`** (optional) links a library file. A path starting with `/` is
  relative to the library root (preferred). `page` is for PDFs. Only link
  files that exist; check with `ls` first.

## The view: requirements

Whatever it looks like, the page must:

1. **Render entirely from the state block** (`proread.getState()`; fall back
   to parsing the block's text when `window.proread` is absent, e.g. in a
   normal browser, and show a read-only note there).
2. **Show at a glance:** what's in progress (Now), what was done recently and
   when (from `doneAt` / the log), the frontier (Up next), and overall
   progress. Show the full structure too, with dependencies visible in some
   form.
3. **Let the user click to change status** (at least: advance
   todo → doing → done, reopen, and skip / unskip). Every change must set the
   timestamps above, append a log event, update `updated`, then save with
   `proread.setState(state)`. Saving is the ONLY way the page writes.
4. **Open sources** with `proread.openFile(path, { page })`.
5. **Be one self-contained file:** inline CSS and JS, no build step. Loading
   a small library from a CDN is fine, but the page must still work (at least
   as a readable outline) if the network is down. Respect light and dark
   (`prefers-color-scheme`). No `alert()`/`confirm()`.
6. **Contain exactly one `proread-state` block**, never containing the text
   `</script>`.

### Visual formats to offer

Suggest one when creating, or build whichever the user names:

- **Outline + dashboard:** the template. Good default for linear-ish material.
- **Layered graph:** columns by dependency depth (items with no prerequisites
  first), edges drawn as lines; status as node color. Best when the DAG is
  genuinely branchy.
- **Frontier-first:** a big "you can start any of these" panel, with the
  rest of the graph collapsed behind it. Good for self-directed study.
- **Kanban:** columns for todo / doing / done (blocked items marked). Good
  for many small items.
- **Timeline:** done items placed by `doneAt`, the plan projected ahead.
  Good for reviewing pace.

## Creating a syllabus

1. Read the source material (the notes, the book's table of contents via the
   index, a course outline) and plan modules, items, and real prerequisites.
2. Build the page: copy `template.html`
   (`cp .claude/skills/syllabus/template.html <target>.html`) and replace the
   state block, or write a new view meeting the requirements above.
3. Validate the state (below), then tell the user where it is.

## Updating a syllabus

The user will say things like "I finished chapter 3", "skip the proofs", "I'm
behind, re-plan", "add these papers".

1. **Re-read the file first.** The user has probably clicked since you last
   saw it; the state block is the current truth.
2. Edit only the state block: set `status`, fill timestamps with the current
   time, append the matching `log` event, update `updated`.
3. When re-planning, add items with new ids, adjust `after` edges, and mark
   items `skipped` rather than deleting them when they carry history. Deleting
   a never-started `todo` item is fine, but remove its id from every `after`.

## Restyling a syllabus

"Show this as a graph" / "make it a kanban": write a new page meeting the
view requirements and paste the existing state block into it byte-for-byte.
Never regenerate the data while restyling.

## Validating

After any edit, check the state parses, ids are unique, `after` targets
exist, and there are no cycles:

```bash
python3 - "$FILE" <<'PY'
import json, re, sys
s = open(sys.argv[1]).read()
blocks = re.findall(r'id="proread-state"[^>]*>(.*?)</script>', s, re.S)
assert len(blocks) == 1, f"expected one proread-state block, found {len(blocks)}"
st = json.loads(blocks[0])
items = {i["id"]: i for m in st["modules"] for i in m["items"]}
assert len(items) == sum(len(m["items"]) for m in st["modules"]), "duplicate ids"
for i in items.values():
    for d in i.get("after", []):
        assert d in items, f'{i["id"]} depends on missing {d}'
seen, done = set(), set()
def visit(n):
    assert n not in seen, f"cycle through {n}"
    if n in done: return
    seen.add(n)
    for d in items[n].get("after", []): visit(d)
    seen.discard(n); done.add(n)
for n in items: visit(n)
print(f"ok: {len(items)} items")
PY
```

## Reporting progress

For "how am I doing?" / "what's next?", answer from the state block: what's
`doing` and for how long, what was done recently (from `doneAt` / the log),
percent done, and the frontier. Use the log for pace ("four items this
week"). Mention anything that has been `doing` for a long time.

---

*This is an example skill that Proread installed once. Edit it freely, or
delete it. Skills in `.claude/skills/` are yours; Proread never overwrites
them.*
