/**
 * The single extension→kind table. Viewer routing (ViewerPanel via App) and
 * tree icons (FileTree) both derive from this so they can't drift apart.
 */
export type FileKind = 'pdf' | 'epub' | 'html' | 'markdown' | 'kmap' | 'weblink' | 'code'

export function getFileType(name: string): FileKind {
  const ext = name.split('.').pop()?.toLowerCase()
  switch (ext) {
    case 'pdf': return 'pdf'
    case 'epub': return 'epub'
    case 'html': case 'htm': return 'html'
    case 'md': case 'markdown': return 'markdown'
    case 'kmap': return 'kmap'
    case 'weblink': return 'weblink'
    // Anything else opens in the generic code/text viewer, which itself
    // shows an error if the file turns out to be binary/unreadable.
    default: return 'code'
  }
}

/** Extensions that get the code icon (vs. plain document) in the file tree. */
export const CODE_EXTENSIONS = new Set([
  'py', 'js', 'ts', 'tsx', 'jsx', 'json', 'jsonc', 'yaml', 'yml', 'toml',
  'sh', 'zsh', 'bash', 'rb', 'go', 'rs', 'c', 'h', 'cpp', 'java', 'css', 'sql', 'r',
])
