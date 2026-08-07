import React, { useCallback } from 'react'
import { ZoomIn, ZoomOut, Maximize, Minus, Plus } from 'lucide-react'
import { cn } from '../lib/utils'
import { useReactFlow } from 'reactflow'

interface RoadmapZoomControlProps {
  currentZoomLevel: number
  onZoomLevelChange: (level: number) => void
  className?: string
}

export const RoadmapZoomControl: React.FC<RoadmapZoomControlProps> = ({
  currentZoomLevel,
  onZoomLevelChange,
  className
}) => {
  const { zoomIn, zoomOut, fitView } = useReactFlow()

  const toggleDetailLevel = useCallback(() => {
    onZoomLevelChange(currentZoomLevel === 1 ? 2 : 1)
  }, [currentZoomLevel, onZoomLevelChange])

  const isSummaryView = currentZoomLevel === 1

  const btnClass = cn(
    'w-8 h-8 p-0 rounded-md border-0 flex items-center justify-center',
    'transition-all duration-200 cursor-pointer',
    'hover:bg-accent text-muted-foreground hover:text-foreground',
    'group relative'
  )

  return (
    <div
      className={cn(
        'flex flex-col items-center gap-0.5 backdrop-blur-sm border shadow-md rounded-lg transition-all duration-300 p-0.5',
        className
      )}
      style={{
        background: 'var(--card)',
        borderColor: 'var(--border)',
      }}
    >
      {/* Level of Detail Toggle */}
      <button
        className={btnClass}
        style={{ background: 'transparent', border: 'none' }}
        onClick={toggleDetailLevel}
        title={isSummaryView ? 'Show more detail' : 'Show less detail'}
      >
        {isSummaryView ? <Plus className="h-4 w-4" /> : <Minus className="h-4 w-4" />}
      </button>

      {/* Canvas Zoom In */}
      <button
        className={btnClass}
        style={{ background: 'transparent', border: 'none' }}
        onClick={() => zoomIn()}
        title="Zoom In"
      >
        <ZoomIn className="h-4 w-4" />
      </button>

      {/* Fit View */}
      <button
        className={btnClass}
        style={{ background: 'transparent', border: 'none' }}
        onClick={() => fitView({ duration: 800, padding: 0.1 })}
        title="Fit View"
      >
        <Maximize className="h-4 w-4" />
      </button>

      {/* Canvas Zoom Out */}
      <button
        className={btnClass}
        style={{ background: 'transparent', border: 'none' }}
        onClick={() => zoomOut()}
        title="Zoom Out"
      >
        <ZoomOut className="h-4 w-4" />
      </button>
    </div>
  )
}
