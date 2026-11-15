/**
 * Renders text with inline reference buttons for (ref_xxx), (https://...), and [cite:HASH:BLOCK_ID] patterns.
 * Simplified port from frontend/src/components/TextWithReferences.tsx.
 *
 * In the local reader, references can be:
 * - (ref_filename) → opens a file in the workspace
 * - (https://...) → opens a URL in the default browser
 * - [cite:HASH:BLOCK_ID] → scrolls to the cited location in the PDF viewer
 */

import React from 'react'
import { ExternalLink, ArrowUpRight } from 'lucide-react'
import { cn } from '../lib/utils'
import { LINK_CITE_SOURCE, LINK_CITE_TOKEN_SOURCE } from '../../../shared/cite'

// (ref_xxx), (ext_xxx), (https://...), or [cite:HASH:BLOCK_ID]
const REFERENCE_SPLIT_RE = new RegExp(`(\\((?:ref_|ext_)[^)]+\\)|\\(https?:\\/\\/[^)]+\\)|${LINK_CITE_TOKEN_SOURCE})`, 'g')
const CITE_RE = new RegExp(LINK_CITE_SOURCE)

interface TextWithReferencesProps {
  text: string
  onFileReferenceClick?: (refId: string) => void
  onCitationClick?: (hash: string, blockId: string) => void
}

/** Clickable button for file references */
const ReferenceButton: React.FC<{
  refId: string
  onClick: () => void
}> = ({ refId, onClick }) => {
  // Extract readable label from ref ID (e.g. "ref_chapter1" → "chapter1")
  const label = refId.replace(/^ref_/, '').replace(/_/g, ' ')

  return (
    <button
      className={cn(
        'inline-flex items-center gap-1 mx-1 px-2 py-0.5 rounded-md text-xs font-medium',
        'border transition-colors align-middle',
        'hover:bg-accent'
      )}
      style={{
        background: 'var(--card)',
        borderColor: 'var(--border)',
        color: 'var(--foreground)',
      }}
      onClick={(e) => {
        e.stopPropagation()
        e.preventDefault()
        onClick()
      }}
      title={refId}
    >
      <ExternalLink className="h-3 w-3 flex-shrink-0" />
      <span className="truncate max-w-[120px]">{label}</span>
    </button>
  )
}

/** Clickable button for URL citations */
const UrlCitationButton: React.FC<{ url: string }> = ({ url }) => {
  let displayText = 'Source'
  try {
    const urlObj = new URL(url)
    displayText = urlObj.hostname.replace('www.', '')
  } catch {
    displayText = 'Source'
  }

  return (
    <button
      className={cn(
        'inline-flex items-center gap-1 mx-1 px-2 py-0.5 rounded-md text-xs font-medium',
        'border transition-colors align-middle',
        'hover:bg-accent'
      )}
      style={{
        background: 'var(--card)',
        borderColor: 'var(--border)',
        color: 'var(--foreground)',
      }}
      onClick={(e) => {
        e.stopPropagation()
        e.preventDefault()
        window.open(url, '_blank', 'noopener,noreferrer')
      }}
      title={url}
    >
      <ExternalLink className="h-3 w-3 flex-shrink-0" />
      <span className="truncate max-w-[120px]">{displayText}</span>
    </button>
  )
}

/** Clickable button for [cite:HASH:BLOCK_ID] citations */
const CitationButton: React.FC<{
  hash: string
  blockId: string
  onClick: () => void
}> = ({ hash, blockId, onClick }) => {

  return (
    <button
      data-testid="twr-citation-button"
      className={cn(
        'inline-flex items-center gap-1 mx-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium',
        'border transition-colors align-middle',
        'hover:bg-accent'
      )}
      style={{
        background: 'var(--muted)',
        borderColor: 'var(--border)',
        color: 'var(--muted-foreground)',
      }}
      onClick={(e) => {
        e.stopPropagation()
        e.preventDefault()
        onClick()
      }}
      title="Go to this passage in the document"
    >
      <ArrowUpRight className="h-2.5 w-2.5 flex-shrink-0" />
      <span>Go to</span>
    </button>
  )
}

const MissingReferenceIndicator: React.FC = () => (
  <span className="inline-flex items-center gap-1 text-xs mx-1 px-2 py-1 rounded text-muted-foreground">
    [ref]
  </span>
)

export const TextWithReferences: React.FC<TextWithReferencesProps> = ({
  text,
  onFileReferenceClick,
  onCitationClick,
}) => {
  if (!text) return null

  // Split text by: (ref_xxx), (ext_xxx), (https://...), or [cite:HASH:BLOCK_ID]
  const parts = text.split(REFERENCE_SPLIT_RE)

  return (
    <>
      {parts.map((part, index) => {
        // Check if this part is a [cite:HASH:BLOCK_ID] citation
        const citeMatch = part.match(CITE_RE)
        if (citeMatch) {
          const [, hash, blockId] = citeMatch
          if (onCitationClick) {
            return (
              <CitationButton
                key={index}
                hash={hash}
                blockId={blockId}
                onClick={() => onCitationClick(hash, blockId)}
              />
            )
          }
          // No handler — render as small inline indicator
          return (
            <span key={index} className="text-[10px] text-muted-foreground mx-0.5">[§]</span>
          )
        }

        // Check if this part is a document reference (ref_ or ext_)
        const refMatch = part.match(/\(((?:ref_|ext_)[^)]+)\)/)
        if (refMatch) {
          const refId = refMatch[1]
          if (onFileReferenceClick) {
            return (
              <ReferenceButton
                key={index}
                refId={refId}
                onClick={() => onFileReferenceClick(refId)}
              />
            )
          }
          return <MissingReferenceIndicator key={index} />
        }

        // Check if this part is a URL citation
        const urlMatch = part.match(/\((https?:\/\/[^)]+)\)/)
        if (urlMatch) {
          return <UrlCitationButton key={index} url={urlMatch[1]} />
        }

        // Regular text
        return <span key={index}>{part}</span>
      })}
    </>
  )
}

export default TextWithReferences
