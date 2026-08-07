import { Node, Position } from 'reactflow'

export function getFloatingEdge(sourceNode: Node, targetNode: Node, parentHandleY?: number) {
  const sourceCenterY = sourceNode.position.y + (sourceNode.height || 0) / 2
  const targetCenterY = targetNode.position.y + (targetNode.height || 0) / 2

  const sourceY = parentHandleY !== undefined ? parentHandleY : sourceCenterY
  const targetY = targetCenterY

  return {
    sourceX: sourceNode.position.x + (sourceNode.width || 0),
    sourceY: sourceY,
    targetX: targetNode.position.x,
    targetY: targetY,
    sourcePosition: Position.Right,
    targetPosition: Position.Left,
  }
}
