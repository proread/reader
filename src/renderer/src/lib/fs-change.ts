/**
 * The main process debounces file-watcher bursts into one fs:changed event.
 * `filenames` lists every path touched in the burst; `filename` (the last
 * one) is kept for older listeners. Always match against the whole list: a
 * burst where the indexer writes .proread files alongside a user file would
 * otherwise hide the user file's change (seen as artifacts not live-reloading).
 */
export type FsChange = { filename: string; filenames?: string[] }

/** Whether this change touched a file with the given basename. */
export function touchesBasename(change: FsChange, basename: string | undefined): boolean {
  if (!basename) return false
  const names = change.filenames && change.filenames.length ? change.filenames : [change.filename]
  return names.some((f) => !!f && f.split('/').pop() === basename)
}
