import * as fs from 'fs'
import * as path from 'path'

/**
 * Inject IDs into summary chunk divs: zoom-brief-p-0, zoom-brief-p-1, etc.
 */
export function injectSummaryIds(summaryHtml: string): string {
  let index = 0
  return summaryHtml.replace(
    /<div\s+class="chunk">/gi,
    () => `<div class="chunk" id="zoom-brief-p-${index++}">`
  )
}

/**
 * Clean up raw agent output: strip markdown fences, ensure valid HTML.
 */
function cleanAgentOutput(raw: string): string {
  let html = raw
    .replace(/^```html?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim()

  // If the agent wrapped everything in a single code block
  if (html.startsWith('```')) {
    html = html.replace(/^```[^\n]*\n/, '').replace(/\n```$/, '').trim()
  }

  return html
}

/**
 * Post-process a raw summary file written by the agent.
 * Injects IDs into chunk divs if not already present.
 * Returns the processed HTML.
 */
export function postProcessSummaryFile(filePath: string): string {
  if (!fs.existsSync(filePath)) return ''

  let html = fs.readFileSync(filePath, 'utf-8')
  html = cleanAgentOutput(html)

  // Check if IDs are already injected
  if (!html.includes('id="zoom-brief-p-')) {
    html = injectSummaryIds(html)
    // Write back the processed version
    fs.writeFileSync(filePath, html, 'utf-8')
  }

  return html
}

/**
 * Read an existing summary from disk, post-processing if needed.
 * Returns null if it doesn't exist.
 */
export function readSummary(
  rootDir: string,
  fileHash: string,
  summaryType: string,
  chunkFilename: string,
): string | null {
  const safe = chunkFilename.replace(/[^a-zA-Z0-9_.-]/g, '')
  const summaryPath = path.join(
    rootDir, '.proread', 'indexes', fileHash,
    'summaries', summaryType, safe,
  )
  if (!fs.existsSync(summaryPath)) return null

  // Post-process on read (inject IDs if missing)
  return postProcessSummaryFile(summaryPath)
}

/**
 * Get the file path where a summary should be written.
 * Creates the directory if needed.
 */
export function getSummaryPath(
  rootDir: string,
  fileHash: string,
  summaryType: string,
  chunkFilename: string,
): string {
  const safe = chunkFilename.replace(/[^a-zA-Z0-9_.-]/g, '')
  const dir = path.join(rootDir, '.proread', 'indexes', fileHash, 'summaries', summaryType)
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, safe)
}

/**
 * Delete a cached summary (for regeneration).
 */
export function deleteSummary(
  rootDir: string,
  fileHash: string,
  summaryType: string,
  chunkFilename: string,
): void {
  const safe = chunkFilename.replace(/[^a-zA-Z0-9_.-]/g, '')
  const summaryPath = path.join(
    rootDir, '.proread', 'indexes', fileHash,
    'summaries', summaryType, safe,
  )
  if (fs.existsSync(summaryPath)) {
    fs.unlinkSync(summaryPath)
  }
}

/**
 * Build the summarization prompt for the agent.
 */
export function buildSummarizePrompt(chunkPath: string, outputPath: string): string {
  return `Summarize a book chapter. Read ${chunkPath} and write a brief summary (under 500 words) to ${outputPath}

Rules for the output file:
- Output ONLY valid HTML, no markdown fences, no extra text
- Each section: <div class="chunk"><a class="zoom-forward-link" href="#zoom-original-p-N"></a><p>Summary text...</p></div>
- The href must reference the id of the original chunk this summary covers (link to the FIRST if covering multiple)
- Focus on key arguments, plot points, conclusions. Short paragraphs.
- No id attributes on chunk divs. No html/body wrapper tags.`
}
