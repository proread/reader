/**
 * Knowledge Map viewer for .kmap files.
 * Uses the real kerns.ai RoadmapNode + FloatingEdge components.
 * Auto-refreshes when the file changes on disk.
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { touchesBasename } from '../../lib/fs-change'
import ReactFlow, {
  Node,
  Edge,
  Background,
  ReactFlowProvider,
  useReactFlow,
  MarkerType,
  BackgroundVariant,
  useNodesState,
  useEdgesState,
} from 'reactflow'
import 'reactflow/dist/style.css'
import RoadmapNode, { type RoadmapNodeData, NODE_DIMENSIONS } from '../RoadmapNode'
import FloatingEdge from '../FloatingEdge'
import { calculateTreeLayout } from '../../lib/tree-layout'
import { useRoadmapZoom } from '../../hooks/useRoadmapZoom'
import { RoadmapZoomControl } from '../RoadmapZoomControl'

// --- Types matching the .kmap file schema ---

interface KmapFileNode {
  id: string
  title?: string        // Schema says top-level title
  type?: string
  color?: string        // Agent may put color at top level
  data: {
    label?: string      // Agent may put title as data.label (React Flow convention)
    summary?: string
    color?: string
    tags?: string[]
    [key: string]: any
  }
}

interface KmapFileEdge {
  source: string
  target: string
}

interface KmapFileData {
  id: string
  metadata: Record<string, any>
  nodes: KmapFileNode[]
  edges: KmapFileEdge[]
  status: string
}

// Convert markdown reference links to parenthetical format
const stripMarkdownRefs = (text: string): string => {
  if (!text) return text
  let cleaned = text.replace(
    /\[([^\]]+)\]\(((?:ref_|ext_)[^)]+)\)/g,
    (_match, linkText, refId) => `${linkText} (${refId})`
  )
  cleaned = cleaned.replace(
    /`\(((?:ref_|ext_)[^)]+)\)`/g,
    (_match, refId) => `(${refId})`
  )
  return cleaned
}

// --- Component ---

interface KmapViewerProps {
  filePath: string
  onAskAgent: (prompt: string) => void
  onFileSelect?: (path: string, name: string) => void
  onCitationClick?: (hash: string, blockId: string) => void
}

function KmapFlow({ filePath, onAskAgent, onFileSelect, onCitationClick }: KmapViewerProps) {
  const { fitView, setCenter, getZoom } = useReactFlow()
  const [nodes, setNodes, onNodesChange] = useNodesState([])
  const [edges, setEdges, onEdgesChange] = useEdgesState([])
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null)
  const [expandedNodes, setExpandedNodes] = useState<Set<string>>(new Set())
  const [kmapData, setKmapData] = useState<KmapFileData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const fitViewTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const { currentZoomLevel, setZoomLevel, getNodeDisplayData } = useRoadmapZoom()

  const nodeTypes = useMemo(() => ({ custom: RoadmapNode }), [])
  const edgeTypes = useMemo(() => ({ floating: FloatingEdge }), [])

  // Load .kmap file
  const loadKmap = useCallback(async () => {
    try {
      const text = await window.electronAPI.readTextFile(filePath)
      const parsed: KmapFileData = JSON.parse(text)
      setKmapData(parsed)
      setError(null)
    } catch (err: any) {
      setError(err.message || 'Failed to load .kmap file')
    }
  }, [filePath])

  useEffect(() => { loadKmap() }, [loadKmap])

  // Blank map (single placeholder root): activate it immediately so the seed
  // question box is front and center
  useEffect(() => {
    if (!kmapData) return
    if (kmapData.nodes.length === 1 && kmapData.edges.length === 0 && kmapData.nodes[0].data?.placeholder) {
      setActiveNodeId(kmapData.nodes[0].id)
    }
  }, [kmapData])

  // Reload whenever the underlying file changes on disk (agents edit via the
  // proread-kmap CLI)
  useEffect(() => {
    const base = filePath.split('/').pop()
    const cleanup = window.electronAPI.onFsChanged((change) => {
      if (touchesBasename(change, base)) loadKmap()
    })
    return cleanup
  }, [filePath, loadKmap])

  // --- Ask-a-question-from-a-node ---
  const nodeLabel = (n: KmapFileNode) => n.title || n.data?.label || n.id

  // Absolute path of the proread-kmap CLI, embedded in ask prompts so agents
  // can use it even in workspaces without generated AGENTS.md
  const [kmapCli, setKmapCli] = useState<string | null>(null)
  useEffect(() => {
    window.electronAPI.kmapCliPath().then(setKmapCli).catch(() => {})
  }, [])

  // Assemble the node's neighborhood (self, ancestor path, siblings, children)
  // so the agent gets structured context without parsing the raw .kmap JSON.
  const buildNodeContext = useCallback((nodeId: string): string => {
    if (!kmapData) return ''
    const byId = new Map(kmapData.nodes.map((n) => [n.id, n]))
    const parentOf = new Map(kmapData.edges.map((e) => [e.target, e.source]))
    const node = byId.get(nodeId)
    if (!node) return ''
    const line = (n: KmapFileNode) =>
      `- ${nodeLabel(n)}${n.data?.summary ? `: ${stripMarkdownRefs(n.data.summary)}` : ''}`

    const ancestors: KmapFileNode[] = []
    let cur = parentOf.get(nodeId)
    while (cur) {
      const p = byId.get(cur)
      if (!p) break
      ancestors.unshift(p)
      cur = parentOf.get(cur)
    }
    const parentId = parentOf.get(nodeId)
    const siblings = parentId
      ? kmapData.edges
          .filter((e) => e.source === parentId && e.target !== nodeId)
          .map((e) => byId.get(e.target))
          .filter((n): n is KmapFileNode => !!n)
      : []
    const children = kmapData.edges
      .filter((e) => e.source === nodeId)
      .map((e) => byId.get(e.target))
      .filter((n): n is KmapFileNode => !!n)

    return [
      `Map: ${kmapData.metadata?.name || filePath}`,
      `Node: ${nodeLabel(node)} (id: ${node.id})`,
      node.data?.summary ? `Summary: ${node.data.summary}` : null,
      node.data?.details ? `Details: ${node.data.details}` : null,
      node.data?.tags?.length ? `Tags: ${node.data.tags.join(', ')}` : null,
      ancestors.length
        ? `Path from root: ${ancestors.map(nodeLabel).join(' → ')} → ${nodeLabel(node)}`
        : 'This is the root node.',
      siblings.length ? `Sibling nodes:\n${siblings.map(line).join('\n')}` : null,
      children.length ? `Child nodes:\n${children.map(line).join('\n')}` : null,
    ]
      .filter(Boolean)
      .join('\n')
  }, [kmapData, filePath])

  const askFromNode = useCallback((nodeId: string, question: string) => {
    if (!question.trim() || !kmapData) return
    const node = kmapData.nodes.find((n) => n.id === nodeId)
    const isSeed = !!node?.data?.placeholder && kmapData.edges.length === 0
    if (isSeed) {
      onAskAgent(
        `I just created an empty knowledge map at ${filePath} and want to seed it with a question.\n\n` +
        `Question: ${question.trim()}\n\n` +
        `Research this question in the workspace's indexed documents (grep the .proread searchable_index.txt files under THIS workspace only; ` +
      `if none exist, use your own knowledge and omit [cite] markers) ` +
        `and write the FULL .kmap file at ${filePath}, replacing the placeholder content entirely — this is the one case where ` +
        `you write the whole file rather than using the proread-kmap CLI. Follow the Knowledge Maps skill in this workspace's ` +
        `AGENTS.md/CLAUDE.md exactly: one root node titled after the question's topic (no "placeholder" field), ` +
        `children covering the main findings, every node with data.color/data.summary/data.tags, ` +
        `and [cite:HASH:BLOCK_ID] references in summaries wherever a claim comes from a document. ` +
        `Also answer the question briefly in chat.`
      )
      return
    }
    const context = buildNodeContext(nodeId)
    onAskAgent(
      `I have a question about the node "${node ? nodeLabel(node) : nodeId}" in the knowledge map ${filePath}.\n\n` +
      `Question: ${question.trim()}\n\n` +
      `Context for this node (assembled from the map — node, ancestors, siblings, children):\n${context}\n\n` +
      (kmapCli
        ? `If you need more of the map's structure, run: node "${kmapCli}" get-context --file "${filePath}" --node "${nodeId}" — do not guess and do not parse the .kmap with ad-hoc scripts (python/ruby/jq); the CLI is the interface. `
        : `If you need more of the map's structure, read ${filePath} rather than guessing. `) +
      `Ground your answer in the source documents (grep the .proread indexes under THIS workspace only) and cite with [cite:HASH:BLOCK_ID]. ` +
      `If this workspace has no searchable_index.txt files, answer from your own knowledge, omit [cite] markers, and do not search elsewhere. ` +
      `The only relevant files are the .kmap and the searchable_index.txt indexes — ignore other .proread internals.\n\n` +
      `First answer the question in chat. Then persist the exchange in the map: add exactly ONE concise child node under node id ${nodeId} — ` +
      `title it after the question's topic, and distill your answer into its summary/details (keep the [cite:...] markers). ` +
      (kmapCli
        ? `Do this with: node "${kmapCli}" add-node --file "${filePath}" --parent "${nodeId}" with the fields as a JSON object on stdin ` +
          `({"title", "summary", "details"?, "tags"?}) — only if the CLI fails, edit ${filePath} directly following the Knowledge Maps skill `
        : `Do this by editing ${filePath} following the Knowledge Maps skill `) +
      `(unique id, data.color/data.summary/data.tags required, and add an edge {source: "${nodeId}", target: <new id>}). ` +
      `Do not modify any existing nodes.`
    )
  }, [kmapData, buildNodeContext, onAskAgent, filePath, kmapCli])

  // Toggle expand/collapse
  const toggleExpansion = useCallback((nodeId: string) => {
    setExpandedNodes((prev) => {
      const next = new Set(prev)
      if (next.has(nodeId)) next.delete(nodeId)
      else next.add(nodeId)
      return next
    })
  }, [])

  // Handle file reference clicks — try to open the referenced file
  const handleFileReferenceClick = useCallback((refId: string) => {
    // For now, try to find a file matching the ref ID in the same directory
    const dir = filePath.substring(0, filePath.lastIndexOf('/'))
    // Strip prefix and try common extensions
    const baseName = refId.replace(/^ref_/, '').replace(/^ext_/, '')

    // Try to find and open the file
    const tryExtensions = ['', '.pdf', '.epub', '.md', '.html']
    const tryOpen = async () => {
      for (const ext of tryExtensions) {
        const candidate = `${dir}/${baseName}${ext}`
        try {
          await window.electronAPI.readTextFile(candidate)
          // File exists, open it
          if (onFileSelect) {
            onFileSelect(candidate, baseName + ext)
          }
          return
        } catch {
          continue
        }
      }
      // If nothing found, try opening as URL
      if (refId.startsWith('ext_')) {
        window.open(`https://${baseName}`, '_blank')
      }
    }
    tryOpen()
  }, [filePath, onFileSelect])

  // Build React Flow nodes/edges from kmap data
  // Recalculates layout when activeNodeId changes because focus nodes have different dimensions
  useEffect(() => {
    if (!kmapData) return

    const rootNodeIds = new Set(
      kmapData.nodes
        .filter((n) => !kmapData.edges.some((e) => e.target === n.id))
        .map((n) => n.id)
    )

    // Calculate node levels
    const nodeLevels = new Map<string, number>()
    const calculateNodeLevel = (nodeId: string, visited = new Set<string>()): number => {
      if (nodeLevels.has(nodeId)) return nodeLevels.get(nodeId)!
      if (visited.has(nodeId)) return 0
      if (rootNodeIds.has(nodeId)) { nodeLevels.set(nodeId, 0); return 0 }
      const parentEdge = kmapData.edges.find(e => e.target === nodeId)
      if (!parentEdge) { nodeLevels.set(nodeId, 0); return 0 }
      visited.add(nodeId)
      const level = calculateNodeLevel(parentEdge.source, visited) + 1
      nodeLevels.set(nodeId, level)
      return level
    }
    kmapData.nodes.forEach(n => calculateNodeLevel(n.id))

    const activeNodeLevel = activeNodeId ? (nodeLevels.get(activeNodeId) ?? null) : null

    // Determine visible nodes based on expansion state
    const visibleNodeIds = new Set<string>()
    const addVisibleNodes = (nodeId: string) => {
      visibleNodeIds.add(nodeId)
      if (expandedNodes.has(nodeId)) {
        kmapData.edges
          .filter((e) => e.source === nodeId)
          .forEach((e) => addVisibleNodes(e.target))
      }
    }
    rootNodeIds.forEach((id) => addVisibleNodes(id))

    const visibleNodes = kmapData.nodes.filter((n) => visibleNodeIds.has(n.id))
    const visibleEdges = kmapData.edges.filter(
      (e) => visibleNodeIds.has(e.source) && visibleNodeIds.has(e.target)
    )

    // Create React Flow nodes using the real RoadmapNode data shape
    const rfNodes: Node<RoadmapNodeData>[] = visibleNodes.map((node) => {
      const hasChildNodes = kmapData.edges.some((e) => e.source === node.id)
      const isNodeExpanded = expandedNodes.has(node.id)
      const isActiveNode = node.id === activeNodeId

      // Get zoom-aware display data
      const displayData = getNodeDisplayData(node, isActiveNode)
      const cleanTitle = stripMarkdownRefs(displayData.title)
      const cleanSummary = stripMarkdownRefs(displayData.summary)

      return {
        id: node.id,
        type: 'custom',
        position: { x: 0, y: 0 },
        data: {
          label: cleanTitle,
          description: cleanSummary,
          displayTitle: cleanTitle,
          displayDescription: cleanSummary,
          tags: node.data.tags,
          color: node.data.color || node.color,
          isActive: isActiveNode,
          isRootNode: rootNodeIds.has(node.id),
          hasChildNodes,
          isNodeExpanded,
          hasActiveNode: activeNodeId !== null,
          layoutDirection: 'LR' as const,
          currentZoomLevel,
          nodeLevel: nodeLevels.get(node.id) ?? 0,
          activeNodeLevel,
          documentReferences: node.data.documentReferences,
          nodeData: { details: node.data.details, documentReferences: node.data.documentReferences },
          onToggleExpand: () => toggleExpansion(node.id),
          onAskSubmit: (question: string) => askFromNode(node.id, question),
          askPlaceholder: node.data?.placeholder && kmapData.edges.length === 0
            ? 'Ask a question to start this map…'
            : undefined,
          onFileReferenceClick: handleFileReferenceClick,
          onCitationClick,
        },
      }
    })

    // Apply tree layout
    const layoutNodes = calculateTreeLayout(rfNodes, visibleEdges, 'LR', currentZoomLevel)

    // Create React Flow edges
    const rfEdges: Edge[] = visibleEdges.map((edge) => {
      const isConnectedToActive = edge.target === activeNodeId || edge.source === activeNodeId
      return {
        id: `${edge.source}-${edge.target}`,
        source: edge.source,
        target: edge.target,
        sourceHandle: 'source',
        targetHandle: 'target',
        type: 'floating',
        style: {
          strokeWidth: isConnectedToActive ? 2.5 : 1.5,
          stroke: isConnectedToActive ? 'var(--foreground)' : 'var(--muted-foreground)',
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 12,
          height: 12,
          color: isConnectedToActive ? 'var(--foreground)' : 'var(--muted-foreground)',
        },
      }
    })

    setNodes(layoutNodes)
    setEdges(rfEdges)

    // Fit view after initial load only (not on every active node change)
    if (!activeNodeId) {
      if (fitViewTimeoutRef.current) clearTimeout(fitViewTimeoutRef.current)
      fitViewTimeoutRef.current = setTimeout(() => {
        fitView({ padding: 0.2, duration: 300 })
      }, 100)
    }
  }, [kmapData, activeNodeId, expandedNodes, currentZoomLevel, toggleExpansion, askFromNode, filePath, setNodes, setEdges, fitView, getNodeDisplayData, handleFileReferenceClick])

  // Center view on a node
  const centerOnNode = useCallback(
    (nodeId: string) => {
      const node = nodes.find((n) => n.id === nodeId)
      if (node) {
        const w = node.width || NODE_DIMENSIONS.width
        const h = node.height || 100
        setCenter(node.position.x + w / 2, node.position.y + h / 2, {
          duration: 200,
          zoom: getZoom(),
        })
      }
    },
    [nodes, setCenter, getZoom]
  )

  // Navigate to a node: select it, expand parent chain, center
  const navigateTo = useCallback(
    (nodeId: string) => {
      setActiveNodeId(nodeId)
      if (kmapData) {
        const parentMap = new Map<string, string>()
        kmapData.edges.forEach((e) => parentMap.set(e.target, e.source))
        const toExpand: string[] = []
        let cur = nodeId
        while (parentMap.has(cur)) {
          const pid = parentMap.get(cur)!
          if (!expandedNodes.has(pid)) toExpand.push(pid)
          cur = pid
        }
        if (toExpand.length > 0) {
          setExpandedNodes((prev) => {
            const next = new Set(prev)
            toExpand.forEach((id) => next.add(id))
            return next
          })
        }
      }
      setTimeout(() => centerOnNode(nodeId), 50)
    },
    [kmapData, expandedNodes, centerOnNode]
  )

  // Keyboard navigation: arrows + hjkl
  useEffect(() => {
    if (!kmapData) return

    const parentMap = new Map<string, string>()
    const childrenMap = new Map<string, string[]>()
    kmapData.edges.forEach((e) => {
      parentMap.set(e.target, e.source)
      if (!childrenMap.has(e.source)) childrenMap.set(e.source, [])
      childrenMap.get(e.source)!.push(e.target)
    })

    const rootIds = kmapData.nodes
      .filter((n) => !parentMap.has(n.id))
      .map((n) => n.id)

    const getSiblings = (nodeId: string): string[] => {
      const pid = parentMap.get(nodeId)
      return pid ? childrenMap.get(pid) || [] : rootIds
    }

    const handler = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      )
        return

      const key = e.key

      if (!activeNodeId) {
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'h', 'j', 'k', 'l'].includes(key)) {
          e.preventDefault()
          if (rootIds.length > 0) navigateTo(rootIds[0])
        }
        return
      }

      if (key === 'ArrowRight' || key === 'l') {
        e.preventDefault()
        const children = childrenMap.get(activeNodeId)
        if (children && children.length > 0) {
          if (!expandedNodes.has(activeNodeId)) toggleExpansion(activeNodeId)
          setTimeout(() => navigateTo(children[0]), 50)
        }
        return
      }

      if (key === 'ArrowLeft' || key === 'h') {
        e.preventDefault()
        const pid = parentMap.get(activeNodeId)
        if (pid) navigateTo(pid)
        return
      }

      if (key === 'ArrowDown' || key === 'j') {
        e.preventDefault()
        const siblings = getSiblings(activeNodeId)
        const idx = siblings.indexOf(activeNodeId)
        if (idx >= 0 && idx < siblings.length - 1) navigateTo(siblings[idx + 1])
        return
      }

      if (key === 'ArrowUp' || key === 'k') {
        e.preventDefault()
        const siblings = getSiblings(activeNodeId)
        const idx = siblings.indexOf(activeNodeId)
        if (idx > 0) navigateTo(siblings[idx - 1])
        return
      }

      if (key === 'Enter' || key === ' ') {
        e.preventDefault()
        const children = childrenMap.get(activeNodeId)
        if (children && children.length > 0) toggleExpansion(activeNodeId)
        return
      }

      if (key === 'Escape') {
        e.preventDefault()
        setActiveNodeId(null)
        return
      }

      if (key === 'f' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault()
        fitView({ padding: 0.2, duration: 300 })
        return
      }
    }

    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [kmapData, activeNodeId, expandedNodes, navigateTo, toggleExpansion, fitView])

  // Node click handler
  const onNodeClick = useCallback(
    (_event: React.MouseEvent, node: Node) => {
      setActiveNodeId((prev) => {
        const newId = prev === node.id ? null : node.id
        if (newId) setTimeout(() => centerOnNode(newId), 50)
        return newId
      })
    },
    [centerOnNode]
  )

  const onPaneClick = useCallback(() => setActiveNodeId(null), [])

  if (error) {
    return (
      <div className="h-full flex items-center justify-center">
        <div style={{ color: 'var(--destructive)', textAlign: 'center' }}>
          <p className="text-sm font-medium">Failed to load knowledge map</p>
          <p className="text-xs mt-1 opacity-70">{error}</p>
        </div>
      </div>
    )
  }

  if (!kmapData) {
    return (
      <div className="h-full flex items-center justify-center">
        <p className="text-sm" style={{ color: 'var(--muted-foreground)' }}>Loading map...</p>
      </div>
    )
  }

  return (
    <div className="h-full w-full" style={{ background: 'var(--background)' }}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={onNodeClick}
        onPaneClick={onPaneClick}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        minZoom={0.1}
        maxZoom={2}
        proOptions={{ hideAttribution: true }}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={true}
      >
        <Background variant={BackgroundVariant.Dots} gap={28} size={1} color="color-mix(in oklch, var(--border) 45%, transparent)" />
      </ReactFlow>

      {/* Zoom controls */}
      <RoadmapZoomControl
        currentZoomLevel={currentZoomLevel}
        onZoomLevelChange={setZoomLevel}
        className="absolute bottom-12 right-4"
      />

      {/* Map info footer */}
      <div
        className="absolute bottom-2 left-2 text-xs px-2 py-1 rounded"
        style={{
          background: 'var(--card)',
          color: 'var(--muted-foreground)',
          border: '1px solid var(--border)',
        }}
      >
        {kmapData.nodes.length} nodes · {kmapData.edges.length} edges
        {kmapData.metadata?.name && ` · ${kmapData.metadata.name}`}
      </div>
    </div>
  )
}

export function KmapViewer(props: KmapViewerProps) {
  return (
    <ReactFlowProvider>
      <KmapFlow {...props} />
    </ReactFlowProvider>
  )
}
