# Knowledge Map (.kmap) Creation Skill

## Schema

.kmap files are JSON with this structure:

```json
{
  "id": "unique-id",
  "metadata": { "name": "Map Name" },
  "nodes": [
    {
      "id": "1",
      "title": "Root Topic",
      "type": "topic",
      "data": {
        "summary": "Brief description shown at zoom level 2 and when node is selected",
        "tags": ["tag1", "tag2"],
        "color": "#4f46e5",
        "details": "Longer content shown in focus view when node is selected. Can be multiple paragraphs."
      }
    }
  ],
  "edges": [
    { "source": "1", "target": "2" }
  ],
  "status": "complete"
}
```

## Node Data Fields

| Field | Required | Description |
|-------|----------|-------------|
| `summary` | Yes | Short description. Shown at zoom level 2 and when selected. |
| `tags` | Yes | Array of tag strings. Shown as pills on the node. |
| `color` | **Yes** | Hex color string for node accent. **Never omit.** |
| `details` | Recommended | Longer content shown in focus view when node is selected. |

## Color Palette

Every node MUST have a `color` field. Use colors to group related topics:

| Color | Hex | Use for |
|-------|-----|---------|
| Blue | `#3b82f6` | Core concepts, architecture |
| Green | `#10b981` | Results, outcomes, data |
| Purple | `#8b5cf6` | Methods, algorithms, techniques |
| Orange | `#f59e0b` | Examples, applications, use cases |
| Red | `#ef4444` | Problems, limitations, warnings |
| Pink | `#ec4899` | People, teams, organizations |
| Indigo | `#6366f1` | Theory, foundations, math |
| Teal | `#14b8a6` | Tools, systems, infrastructure |

Siblings can share a color if they cover the same theme, or differ if they cover distinct themes.

## Structure Rules

- Exactly one root node (no incoming edges)
- Node IDs must be unique strings
- Every non-root node has exactly one incoming edge (tree structure)
- Research actual content before creating nodes — never guess

## References in Summaries

Include references to source files or URLs:

- `(ref_filename)` — reference a workspace file. The filename should match without extension. Becomes a clickable button.
- `(https://url)` — reference an external URL. Becomes a clickable link button.
- `[cite:HASH:pdf-block-N]` — cite a specific block from an indexed PDF. Becomes a clickable citation that scrolls to the location.

Example: `"Covers neural networks (ref_deep_learning_ch3) and backpropagation (https://en.wikipedia.org/wiki/Backpropagation). The key insight is attention [cite:10f8452da8a03370:pdf-block-42]."`

## Creating a Knowledge Map

1. Research the relevant documents using grep/search on indexed files
2. Plan the tree structure (root → categories → topics)
3. Write the .kmap file with the schema above
4. Ensure every node has `summary`, `tags`, `color`, and ideally `details`

## Expanding a Node

1. Use `kmapGetNodeContext` to understand the current map structure around the node
2. Read relevant files in the workspace to gather information
3. Use `kmapAddNodes` to add well-researched child nodes with `color`, `tags`, `summary`, and `details`

Do NOT guess — always research workspace content before expanding.
