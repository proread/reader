import React from 'react'
import { BaseEdge, getSmoothStepPath, useStore, EdgeProps } from 'reactflow'
import { getFloatingEdge } from '../lib/floating-edge-utils'

const FloatingEdge: React.FC<EdgeProps> = ({
  id,
  source,
  target,
  style = {},
  markerEnd,
  markerStart,
  data,
}) => {
  const sourceNode = useStore((store) => store.nodeInternals.get(source))
  const targetNode = useStore((store) => store.nodeInternals.get(target))

  if (!sourceNode || !targetNode) return null

  const { sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition } = getFloatingEdge(
    sourceNode,
    targetNode,
    data?.parentHandleY
  )

  const [edgePath] = getSmoothStepPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  })

  return (
    <BaseEdge
      id={id}
      path={edgePath}
      style={style}
      markerEnd={markerEnd}
      markerStart={markerStart}
    />
  )
}

export default FloatingEdge
