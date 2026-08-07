import { useState, useCallback } from 'react'

interface UseRoadmapZoomReturn {
  currentZoomLevel: number
  setZoomLevel: (level: number) => void
  getNodeDisplayData: (node: any, isActiveNode?: boolean) => { title: string; summary: string }
}

export function useRoadmapZoom(): UseRoadmapZoomReturn {
  const [currentZoomLevel, setCurrentZoomLevel] = useState<number>(1)

  const getNodeDisplayData = useCallback((node: any, isActiveNode: boolean = false): { title: string; summary: string } => {
    const nodeData = node?.data || {}
    const originalTitle = node?.title || nodeData?.label || ''
    const originalSummary = nodeData?.summary || ''

    const effectiveZoomLevel = isActiveNode ? 2 : currentZoomLevel

    if (effectiveZoomLevel === 1) {
      const zoomTitle = nodeData?.title_zoom_1
      return {
        title: zoomTitle || originalTitle,
        summary: originalSummary
      }
    } else {
      return {
        title: originalTitle,
        summary: originalSummary
      }
    }
  }, [currentZoomLevel])

  const setZoomLevel = useCallback((level: number) => {
    if (level < 1 || level > 2) return
    setCurrentZoomLevel(level)
  }, [])

  return { currentZoomLevel, setZoomLevel, getNodeDisplayData }
}
