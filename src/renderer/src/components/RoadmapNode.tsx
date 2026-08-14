/**
 * Custom React Flow node for knowledge maps.
 * Ported from frontend/src/components/RoadmapNode.tsx
 * Stripped: FocusNodeContent, TTS, completion, view status, WebSocket
 * Kept: All visual rendering, hover states, stacked cards, dynamic sizing, zoom-aware content, tags, refs
 */

import { useState, useEffect, useRef } from 'react'
import { Handle, Position, useReactFlow, type NodeProps } from 'reactflow'
// Note: removed framer-motion AnimatePresence from titles — it caused titles to get stuck
// at opacity:0 when React Flow nodes remount (e.g. navigating away from kmap and back)
import { cn } from '../lib/utils'
import { calculateNodeContentHeight } from '../lib/text-measurement'
import { ChevronRight, ChevronDown, Plus, MessageCircle } from 'lucide-react'
import TextWithReferences from './TextWithReferences'
import { devLog } from '../lib/dev-logger'

export interface RoadmapNodeData {
  // Core display
  label: string
  displayTitle?: string
  displayDescription?: string
  description?: string
  tags?: string[]
  color?: string

  // Node state
  isActive?: boolean
  isHighlighted?: boolean
  isRootNode?: boolean
  hasChildNodes?: boolean
  isNodeExpanded?: boolean

  // Layout and display
  layoutDirection?: 'TB' | 'LR'
  currentZoomLevel?: number
  hasActiveNode?: boolean
  nodeLevel?: number
  activeNodeLevel?: number | null

  // Document references
  documentReferences?: any[]
  nodeData?: {
    details?: string
    documentReferences?: any[]
  }

  // Callbacks
  onToggleExpand?: () => void
  onAskSubmit?: (question: string) => void
  askPlaceholder?: string
  onFileReferenceClick?: (refId: string) => void
  onCitationClick?: (hash: string, blockId: string) => void

  // Calculated dimensions
  calculatedWidth?: number
  calculatedHeight?: number
}

type RoadmapNodeProps = NodeProps<RoadmapNodeData>

const ACTIVE_LEVEL_WIDTH_MULTIPLIER = 1.10

export const NODE_DIMENSIONS = {
  width: 400,
  minHeight: 60,
  laptop: { width: 350, minHeight: 56 },
  mobile: { width: 320, minHeight: 60 }
}

export const getResponsiveNodeWidth = (): number => {
  const width = window.innerWidth
  if (width < 640) return NODE_DIMENSIONS.mobile.width
  if (width >= 1024 && width < 1440) return NODE_DIMENSIONS.laptop.width
  return NODE_DIMENSIONS.width
}

export const calculateNodeDimensions = (
  nodeData: RoadmapNodeData,
  zoomLevel: number = 1
): { width: number; height: number } => {
  const hasActiveNode = nodeData.hasActiveNode || false
  const nodeLevel = nodeData.nodeLevel ?? 0
  const activeNodeLevel = nodeData.activeNodeLevel
  const isAtActiveLevel = hasActiveNode && activeNodeLevel !== null && nodeLevel === activeNodeLevel

  const baseWidth = getResponsiveNodeWidth()
  const nodeWidth = isAtActiveLevel ? baseWidth * ACTIVE_LEVEL_WIDTH_MULTIPLIER : baseWidth

  if (nodeData.calculatedWidth && nodeData.calculatedHeight) {
    if (Math.abs(nodeData.calculatedWidth - nodeWidth) < 1) {
      return { width: nodeData.calculatedWidth, height: nodeData.calculatedHeight }
    }
  }

  const displayTitle = nodeData.displayTitle || nodeData.label
  const displayDescription = nodeData.displayDescription || nodeData.description
  const shouldShowDescription = (zoomLevel === 2 || nodeData.isActive) && !!displayDescription
  const shouldShowFocusContent = nodeData.isActive && !!displayDescription

  if (shouldShowFocusContent) {
    // Focus mode: reserve as much space as the card can actually grow to
    // (see maxHeight below) so expanded cards don't overlap the row after them
    return { width: nodeWidth, height: 520 }
  }

  const calculatedHeight = calculateNodeContentHeight(
    displayTitle || '',
    shouldShowDescription ? displayDescription || '' : '',
    zoomLevel,
    nodeWidth,
    32,
    nodeData.tags || [],
    false
  )

  return {
    width: nodeWidth,
    height: Math.max(calculatedHeight, NODE_DIMENSIONS.minHeight)
  }
}

const FONT_SIZES = {
  0: { title: 'text-lg font-semibold', tag: 'text-xs', description: 'text-sm' },
  1: { title: 'text-base font-semibold', tag: 'text-xs', description: 'text-sm' },
  2: { title: 'text-base font-semibold', tag: 'text-xs', description: 'text-sm' }
}

const RoadmapNode = ({ data, isConnectable, id }: RoadmapNodeProps) => {
  const [isActuallyHovered, setIsActuallyHovered] = useState(false)
  const [shouldShowButtons, setShouldShowButtons] = useState(false)
  const [askText, setAskText] = useState('')
  const buttonTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const nodeRef = useRef<HTMLDivElement>(null)
  const { setNodes } = useReactFlow()

  const handleTextClick = (e: React.MouseEvent) => {
    const target = e.currentTarget as HTMLElement
    const hadSelectionAtMouseDown = target.dataset.hadSelectionAtMouseDown === 'true'
    const selection = window.getSelection()
    const hasSelectionNow = (selection?.toString() || '').length > 0

    if (hadSelectionAtMouseDown || hasSelectionNow) {
      e.stopPropagation()
      return
    }
  }

  const layoutDirection = data.layoutDirection || 'LR'
  const hasChildNodes = data.hasChildNodes || false
  const isNodeExpanded = data.isNodeExpanded || false
  const onToggleExpand = data.onToggleExpand
  const isNodeActive = data.isActive || false
  const isHighlighted = data.isHighlighted || false

  const displayTitle = data.displayTitle || data.label
  const displayDescription = data.displayDescription || data.description
  const currentZoomLevel = data.currentZoomLevel ?? 1

  const hasActiveNode = data.hasActiveNode || false
  const nodeLevel = data.nodeLevel ?? 0
  const activeNodeLevel = data.activeNodeLevel
  const isAtActiveLevel = hasActiveNode && activeNodeLevel !== null && nodeLevel === activeNodeLevel

  const baseWidth = getResponsiveNodeWidth()
  const nodeWidth = isAtActiveLevel ? baseWidth * ACTIVE_LEVEL_WIDTH_MULTIPLIER : baseWidth

  const shouldShowDescription = (currentZoomLevel === 2 || isNodeActive) && !!displayDescription && !isNodeActive
  const shouldShowFocusContent = isNodeActive && !!displayDescription
  const isUnexploredNode = !displayDescription || displayDescription.trim() === ''

  // Get focus content data
  const nodeDetails = data.nodeData?.details
  const docRefs = data.nodeData?.documentReferences || data.documentReferences || []

  const nodeHeight = (() => {
    if (shouldShowFocusContent) return 520 // Layout spacing for focus view; matches card's maxHeight below

    const calculatedHeight = calculateNodeContentHeight(
      displayTitle || '',
      shouldShowDescription ? displayDescription || '' : '',
      currentZoomLevel,
      nodeWidth,
      32,
      data.tags || [],
      false
    )
    return Math.max(calculatedHeight, NODE_DIMENSIONS.minHeight)
  })()

  useEffect(() => {
    const newWidth = nodeWidth
    const newHeight = nodeHeight
    if (data.calculatedWidth !== newWidth || data.calculatedHeight !== newHeight) {
      setNodes((nodes) =>
        nodes.map((node) =>
          node.id === id
            ? {
                ...node,
                data: { ...node.data, calculatedWidth: newWidth, calculatedHeight: newHeight }
              }
            : node
        )
      )
    }
  }, [id, nodeHeight, nodeWidth, setNodes, data.calculatedWidth, data.calculatedHeight, hasActiveNode, isAtActiveLevel])

  const effectiveZoomLevel = isNodeActive ? 2 : currentZoomLevel
  const fontSizes = FONT_SIZES[effectiveZoomLevel as keyof typeof FONT_SIZES] || FONT_SIZES[1]

  // Prevent scroll propagation to ReactFlow in focus mode
  useEffect(() => {
    if (!shouldShowFocusContent || !nodeRef.current) return
    const el = nodeRef.current
    const handleWheel = (e: WheelEvent) => {
      e.stopPropagation()
      e.stopImmediatePropagation()
      // Allow scrolling within the node if it has overflow
      if (el.scrollHeight > el.clientHeight) {
        const atTop = el.scrollTop === 0 && e.deltaY < 0
        const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight && e.deltaY > 0
        if (atTop || atBottom) e.preventDefault()
      } else {
        e.preventDefault()
      }
    }
    el.addEventListener('wheel', handleWheel, { passive: false, capture: true })
    return () => el.removeEventListener('wheel', handleWheel, { capture: true } as any)
  }, [shouldShowFocusContent])

  useEffect(() => {
    if (isActuallyHovered || isNodeActive) {
      if (buttonTimeoutRef.current) {
        clearTimeout(buttonTimeoutRef.current)
        buttonTimeoutRef.current = null
      }
      setShouldShowButtons(true)
    } else {
      buttonTimeoutRef.current = setTimeout(() => setShouldShowButtons(false), 500)
    }
    return () => {
      if (buttonTimeoutRef.current) clearTimeout(buttonTimeoutRef.current)
    }
  }, [isActuallyHovered, isNodeActive])

  const sourcePosition = layoutDirection === 'TB' ? Position.Bottom : Position.Right
  const targetPosition = layoutDirection === 'TB' ? Position.Top : Position.Left
  const handleClassName = layoutDirection === 'TB'
    ? '!bg-transparent !border-none !w-16 !h-4'
    : '!bg-transparent !border-none !w-4 !h-16'

  return (
    <div>
      <Handle type="source" position={sourcePosition} id="source" isConnectable={isConnectable} className={handleClassName} />
      <Handle type="target" position={targetPosition} id="target" isConnectable={isConnectable} className={handleClassName} />

      <div
        className="relative"
        onMouseEnter={() => setIsActuallyHovered(true)}
        onMouseLeave={() => setIsActuallyHovered(false)}
      >
        {/* Hover action buttons */}
        {(shouldShowButtons || isNodeActive) && !isUnexploredNode && (
          <div
            className="absolute -top-12 left-1/2 transform -translate-x-1/2 flex items-center gap-1 rounded-lg p-1 z-10"
            style={{
              background: 'var(--card)',
              border: '1px solid var(--border)',
              boxShadow: '0 4px 12px rgba(0,0,0,0.2)',
            }}
            onMouseEnter={() => setIsActuallyHovered(true)}
            onMouseLeave={() => setIsActuallyHovered(false)}
          >
            {hasChildNodes && onToggleExpand && (
              <button
                className="h-7 text-xs flex items-center gap-1 px-2 rounded-md transition-colors hover:bg-accent"
                style={{ background: 'transparent', border: 'none', color: 'var(--foreground)', cursor: 'pointer' }}
                onClick={(e) => { e.stopPropagation(); onToggleExpand() }}
              >
                {isNodeExpanded ? (
                  <><ChevronDown className="h-3 w-3" /><span className="font-medium">Collapse</span></>
                ) : (
                  <><ChevronRight className="h-3 w-3" /><span className="font-medium">Expand</span></>
                )}
              </button>
            )}

          </div>
        )}

        {/* Stacked cards for collapsed nodes with children */}
        {hasChildNodes && !isNodeExpanded && (
          <div
            className="absolute inset-0 pointer-events-auto cursor-pointer group"
            onClick={(e) => { e.stopPropagation(); onToggleExpand?.() }}
          >
            <div
              className="absolute top-0 left-0 right-0 bottom-0 rounded-lg transform translate-x-[8px] translate-y-[8px] -z-[1] transition-transform duration-200 group-hover:translate-x-[10px] group-hover:translate-y-[10px]"
              style={{
                background: 'var(--card)',
                border: '1px solid var(--border)',
              }}
            />
            <div
              className="absolute top-0 left-0 right-0 bottom-0 rounded-lg transform translate-x-[16px] translate-y-[16px] -z-[2] transition-transform duration-200 group-hover:translate-x-[20px] group-hover:translate-y-[20px]"
              style={{
                background: 'var(--card)',
                border: '1px solid var(--border)',
                opacity: 0.95,
              }}
            />
            <div
              className="absolute top-0 left-0 right-0 bottom-0 rounded-lg transform translate-x-[24px] translate-y-[24px] -z-[3] transition-transform duration-200 group-hover:translate-x-[30px] group-hover:translate-y-[30px]"
              style={{
                background: 'var(--card)',
                border: '1px solid var(--border)',
                opacity: 0.9,
              }}
            />
          </div>
        )}

        {/* Main node card */}
        <div
          ref={nodeRef}
          data-node-id={id}
          data-node-title={displayTitle}
          className={cn(
            'rounded-lg relative backdrop-blur-sm',
            'transition-all duration-300 ease-out',
            isUnexploredNode
              ? 'border-2 border-dashed hover:border-solid overflow-hidden'
              : 'border-2',
            shouldShowFocusContent ? 'overflow-auto' : 'overflow-hidden',
            isNodeActive
              ? shouldShowFocusContent
                ? 'border-primary shadow-2xl'
                : 'scale-105 border-primary shadow-2xl'
              : isUnexploredNode
                ? 'hover:shadow-lg hover:scale-[1.02]'
                : 'hover:shadow-lg hover:scale-[1.02]',
            shouldShowButtons && !isUnexploredNode && 'shadow-xl transform -translate-y-1',
            hasChildNodes && !isNodeExpanded && 'shadow-2xl',
            isHighlighted && 'ring-2 ring-primary/50 border-primary/70',
            hasActiveNode && !isNodeActive && 'opacity-60'
          )}
          style={{
            width: `${nodeWidth}px`,
            height: 'auto',
            maxHeight: shouldShowFocusContent ? '500px' : undefined,
            background: 'var(--card)',
            borderColor: isNodeActive
              ? 'var(--primary)'
              : isUnexploredNode
                ? 'var(--muted-foreground)'
                : data.color || 'var(--border)',
            borderWidth: isNodeActive ? '2px' : isUnexploredNode ? '2px' : '1.5px',
            boxShadow: isNodeActive
              ? '0 20px 40px -12px rgba(var(--primary-rgb, 0,0,0), 0.25)'
              : hasChildNodes && !isNodeExpanded
                ? '0 10px 30px -5px rgba(0,0,0,0.1)'
                : '0 4px 20px -2px rgba(0,0,0,0.05)',
            zIndex: isNodeActive ? (shouldShowFocusContent ? 20 : 10) : 1,
            transition: 'height 0.3s cubic-bezier(0.4, 0, 0.2, 1), box-shadow 0.3s ease-out, border-color 0.2s ease-out'
          }}
          onMouseEnter={() => setIsActuallyHovered(true)}
          onMouseLeave={() => setIsActuallyHovered(false)}
        >
          {shouldShowFocusContent ? (
            /* Focus view for active node — shows summary, details, and document references */
            <div className="flex flex-col h-full">
              {/* Color header */}
              <div
                className="p-4 pb-3"
                style={{
                  background: data.color ? `${data.color}60` : 'transparent'
                }}
              >
                <div className={cn('leading-tight whitespace-normal break-words text-base font-semibold')} style={{ lineHeight: 1.3 }}>
                  {displayTitle}
                </div>
                {data.tags && data.tags.length > 0 && (
                  <div className="flex gap-1 mt-2 flex-wrap">
                    {data.tags.map((tag, i) => (
                      <span key={i} className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium bg-secondary/60 text-secondary-foreground border border-border/30">
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Summary */}
              {displayDescription && (
                <div className="px-4 pt-2 pb-2">
                  <p
                    className="text-sm text-muted-foreground whitespace-normal break-words"
                    style={{ lineHeight: 1.5 }}
                    onMouseDown={(e) => {
                      e.currentTarget.dataset.hadSelectionAtMouseDown = ((window.getSelection()?.toString() || '').length > 0).toString()
                      e.stopPropagation()
                    }}
                    onClick={handleTextClick}
                  >
                    <TextWithReferences text={displayDescription} onFileReferenceClick={data.onFileReferenceClick} onCitationClick={data.onCitationClick} />
                  </p>
                </div>
              )}

              {/* Details */}
              {nodeDetails && (
                <div className="px-4 pt-1 pb-2 border-t border-border/30">
                  <p
                    className="text-sm text-foreground/80 whitespace-pre-wrap break-words"
                    style={{ lineHeight: 1.6 }}
                    onMouseDown={(e) => {
                      e.currentTarget.dataset.hadSelectionAtMouseDown = ((window.getSelection()?.toString() || '').length > 0).toString()
                      e.stopPropagation()
                    }}
                    onClick={handleTextClick}
                  >
                    <TextWithReferences text={nodeDetails} onFileReferenceClick={data.onFileReferenceClick} onCitationClick={data.onCitationClick} />
                  </p>
                </div>
              )}

              {/* Document references */}
              {docRefs.length > 0 && (
                <div className="px-4 pt-1 pb-3 border-t border-border/30">
                  <div className="text-xs font-medium text-muted-foreground mb-1">References</div>
                  <div className="flex flex-wrap gap-1">
                    {docRefs.map((ref: any, i: number) => (
                      <button
                        key={i}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs border hover:bg-accent transition-colors"
                        style={{ background: 'var(--card)', borderColor: 'var(--border)', color: 'var(--foreground)' }}
                        onClick={(e) => {
                          e.stopPropagation()
                          if (ref.id && data.onFileReferenceClick) data.onFileReferenceClick(ref.id)
                          else if (ref.url) window.open(ref.url, '_blank')
                        }}
                        title={ref.title || ref.source_title || ref.id}
                      >
                        {ref.title || ref.source_title || ref.id || `Reference ${i + 1}`}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Ask box — type a question about this node, Enter sends to the agent */}
              {data.onAskSubmit && (
                <div
                  className="px-4 py-2.5 mt-auto border-t border-border/30 flex items-center gap-2 nodrag"
                  onClick={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  <MessageCircle className="h-3.5 w-3.5 flex-shrink-0" style={{ color: 'var(--muted-foreground)' }} />
                  <input
                    value={askText}
                    onChange={(e) => setAskText(e.target.value)}
                    onKeyDown={(e) => {
                      e.stopPropagation()
                      if (e.key === 'Enter' && askText.trim()) {
                        data.onAskSubmit!(askText.trim())
                        setAskText('')
                      }
                      if (e.key === 'Escape') (e.target as HTMLInputElement).blur()
                    }}
                    placeholder={data.askPlaceholder || 'Ask follow up…'}
                    className="flex-1 bg-transparent text-sm outline-none"
                    style={{ color: 'var(--foreground)' }}
                    spellCheck={false}
                  />
                </div>
              )}
            </div>
          ) : (
          <div className="flex flex-col h-full">
            {/* Zoom level < 2: full color background mode */}
            {currentZoomLevel < 2 ? (
              <div
                className="h-full p-4 rounded-lg"
                style={{
                  background: data.color && !isUnexploredNode ? `${data.color}60` : 'transparent'
                }}
              >
                <div className="flex items-start justify-between gap-2 h-full">
                  <div className="flex-1 min-w-0">
                    <div
                      className={cn(
                        'pr-2 leading-tight whitespace-normal break-words',
                        fontSizes.title,
                        isUnexploredNode && 'text-muted-foreground italic'
                      )}
                      style={{ lineHeight: 1.3 }}
                      onMouseDown={(e: React.MouseEvent<HTMLDivElement>) => {
                        e.currentTarget.dataset.hadSelectionAtMouseDown = ((window.getSelection()?.toString() || '').length > 0).toString()
                        e.stopPropagation()
                      }}
                      onClick={handleTextClick}
                    >
                      {displayTitle}
                    </div>

                    {/* Tags at zoom < 2 */}
                    {!shouldShowDescription && data.tags && data.tags.length > 0 && (
                      <div className="flex gap-1 mt-2">
                        {data.tags.slice(0, 2).map((tag, index) => (
                          <span
                            key={index}
                            className={cn(
                              'inline-flex items-center px-2 py-0.5 rounded-md font-medium',
                              'bg-secondary/60 text-secondary-foreground shadow-sm',
                              'border border-border/30',
                              fontSizes.tag
                            )}
                          >
                            {tag}
                          </span>
                        ))}
                        {data.tags.length > 2 && (
                          <span className={cn(
                            'inline-flex items-center px-2 py-0.5 rounded-md font-medium',
                            'bg-muted/50 text-muted-foreground border border-border/30',
                            fontSizes.tag
                          )}>
                            +{data.tags.length - 2}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              /* Zoom level 2: header/content separation */
              <>
                <div
                  className="p-4 pb-3 relative"
                  style={{
                    background: data.color && !isUnexploredNode ? `${data.color}60` : 'transparent'
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <div
                        className={cn(
                          'pr-2 leading-tight whitespace-normal break-words',
                          fontSizes.title,
                          isUnexploredNode && 'text-muted-foreground italic'
                        )}
                        style={{ lineHeight: 1.3 }}
                        onMouseDown={(e: React.MouseEvent<HTMLDivElement>) => {
                          e.currentTarget.dataset.hadSelectionAtMouseDown = ((window.getSelection()?.toString() || '').length > 0).toString()
                          e.stopPropagation()
                        }}
                        onClick={handleTextClick}
                      >
                        {displayTitle}
                      </div>

                      {/* Tags at zoom 2 */}
                      {data.tags && data.tags.length > 0 && (
                        <div className="flex gap-1 mt-2">
                          {data.tags.slice(0, 2).map((tag, index) => (
                            <span
                              key={index}
                              className={cn(
                                'inline-flex items-center px-2 py-0.5 rounded-md font-medium',
                                'bg-secondary/60 text-secondary-foreground shadow-sm',
                                'border border-border/30',
                                fontSizes.tag
                              )}
                            >
                              {tag}
                            </span>
                          ))}
                          {data.tags.length > 2 && (
                            <span className={cn(
                              'inline-flex items-center px-2 py-0.5 rounded-md font-medium',
                              'bg-muted/50 text-muted-foreground border border-border/30',
                              fontSizes.tag
                            )}>
                              +{data.tags.length - 2}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Description content with TextWithReferences */}
                {shouldShowDescription && (
                  <div
                    className="flex-1 px-4 pt-4 pb-4 -mt-3"
                    style={{ borderTopLeftRadius: '1.5rem', borderTopRightRadius: '1.5rem' }}
                  >
                    <p
                      className={cn('text-muted-foreground whitespace-normal break-words', fontSizes.description)}
                      style={{ lineHeight: 1.5 }}
                      onMouseDown={(e) => {
                        e.currentTarget.dataset.hadSelectionAtMouseDown = ((window.getSelection()?.toString() || '').length > 0).toString()
                        e.stopPropagation()
                      }}
                      onClick={handleTextClick}
                    >
                      <TextWithReferences
                        text={displayDescription!}
                        onFileReferenceClick={data.onFileReferenceClick}
                        onCitationClick={data.onCitationClick}
                      />
                    </p>
                  </div>
                )}
              </>
            )}
          </div>
          )}
        </div>
      </div>
    </div>
  )
}

export default RoadmapNode
