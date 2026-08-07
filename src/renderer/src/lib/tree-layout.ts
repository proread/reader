/**
 * Tree layout utilities for .kmap files.
 * Ported from frontend/src/lib/utils/tree-layout.ts (naive layout only, no D3).
 */

import { Node } from 'reactflow'
import { devWarn } from './dev-logger'
import { NODE_DIMENSIONS, calculateNodeDimensions, type RoadmapNodeData } from '../components/RoadmapNode'

// Get node dimensions for a specific ReactFlow node
export const getNodeDimensions = (node: Node<RoadmapNodeData>, zoomLevel: number = 1) => {
  if (node.width && node.height) {
    return { width: node.width, height: node.height }
  }
  return calculateNodeDimensions(node.data, zoomLevel)
}

interface RoadmapDataEdge {
  source: string
  target: string
}

export const calculateNaiveLayout = (
  nodes: Node<RoadmapNodeData>[],
  edges: RoadmapDataEdge[],
  layoutDirection: 'TB' | 'LR' = 'TB',
  zoomLevel: number = 1
) => {
  const nodeMap = new Map(nodes.map(n => [n.id, n]))
  const childrenMap = new Map<string, string[]>()

  edges.forEach(({ source, target }) => {
    if (nodeMap.has(source) && nodeMap.has(target)) {
      if (!childrenMap.has(source)) childrenMap.set(source, [])
      childrenMap.get(source)!.push(target)
    }
  })

  const root = nodes.find(n => !edges.some(e => e.target === n.id && nodeMap.has(e.source)))
  if (!root) return nodes

  const siblingPadding = 50
  const levelPadding = 120

  const layoutNode = (
    id: string,
    depth: number,
    position: { x: number; y: number }
  ): { width: number; height: number } => {
    const node = nodeMap.get(id)
    if (!node) {
      devWarn(`Node with id ${id} not found in nodeMap during layout`)
      return { width: 0, height: 0 }
    }

    const nodeDimensions = getNodeDimensions(node, zoomLevel)
    const width = nodeDimensions.width
    const height = nodeDimensions.height

    node.position = position

    const children = childrenMap.get(id) || []
    if (children.length === 0) {
      return { width, height }
    }

    let maxWidth = width
    let maxHeight = height
    let currentOffset = 0

    children.forEach((childId) => {
      const childNode = nodeMap.get(childId)
      if (!childNode) return

      let childPosition: { x: number; y: number }

      if (layoutDirection === 'LR') {
        childPosition = {
          x: position.x + width + levelPadding,
          y: position.y + currentOffset
        }
      } else {
        childPosition = {
          x: position.x + currentOffset,
          y: position.y + height + levelPadding
        }
      }

      const childBounds = layoutNode(childId, depth + 1, childPosition)

      if (layoutDirection === 'LR') {
        currentOffset += childBounds.height + siblingPadding
        maxHeight = Math.max(maxHeight, currentOffset - siblingPadding)
        maxWidth = Math.max(maxWidth, width + levelPadding + childBounds.width)
      } else {
        currentOffset += childBounds.width + siblingPadding
        maxWidth = Math.max(maxWidth, currentOffset - siblingPadding)
        maxHeight = Math.max(maxHeight, height + levelPadding + childBounds.height)
      }
    })

    return { width: maxWidth, height: maxHeight }
  }

  layoutNode(root.id, 0, { x: 0, y: 0 })
  return Array.from(nodeMap.values())
}

export const calculateTreeLayout = (
  nodes: Node<RoadmapNodeData>[],
  edges: RoadmapDataEdge[],
  layoutDirection: 'TB' | 'LR' = 'TB',
  zoomLevel: number = 1
) => {
  return calculateNaiveLayout(nodes, edges, layoutDirection, zoomLevel)
}
