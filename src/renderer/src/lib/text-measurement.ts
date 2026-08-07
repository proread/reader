/**
 * Utility functions for measuring text dimensions.
 * Ported from frontend/src/lib/utils/text-measurement.ts
 */

export interface TextMeasurementParams {
  text: string
  fontSize: number
  fontWeight?: string
  fontFamily?: string
  maxWidth: number
  lineHeight?: number
}

export interface TextDimensions {
  width: number
  height: number
  lineCount: number
}

let canvasContext: CanvasRenderingContext2D | null = null

function getCanvasContext(): CanvasRenderingContext2D {
  if (!canvasContext) {
    const canvas = document.createElement('canvas')
    canvasContext = canvas.getContext('2d')
    if (!canvasContext) {
      throw new Error('Failed to create canvas context for text measurement')
    }
  }
  return canvasContext
}

export function measureText(params: TextMeasurementParams): TextDimensions {
  const {
    text,
    fontSize,
    fontWeight = 'normal',
    fontFamily = 'system-ui, -apple-system, sans-serif',
    maxWidth,
    lineHeight = 1.5
  } = params

  const ctx = getCanvasContext()
  ctx.font = `${fontWeight} ${fontSize}px ${fontFamily}`

  const words = text.split(' ')
  const lines: string[] = []
  let currentLine = ''

  for (const word of words) {
    const testLine = currentLine ? `${currentLine} ${word}` : word
    const metrics = ctx.measureText(testLine)

    if (metrics.width > maxWidth && currentLine) {
      lines.push(currentLine)
      currentLine = word
    } else {
      currentLine = testLine
    }
  }

  if (currentLine) {
    lines.push(currentLine)
  }

  const lineCount = lines.length
  const actualLineHeight = fontSize * lineHeight
  const totalHeight = lineCount * actualLineHeight

  const actualWidth = Math.max(
    ...lines.map(line => ctx.measureText(line).width)
  )

  return {
    width: Math.min(actualWidth, maxWidth),
    height: totalHeight,
    lineCount
  }
}

export const FONT_SIZE_MAP = {
  0: { title: 18, description: 14, tag: 12 },
  1: { title: 16, description: 14, tag: 12 },
  2: { title: 16, description: 14, tag: 12 }
} as const

export const FONT_WEIGHT_MAP = {
  title: '600',
  description: '400',
  tag: '500'
} as const

export function calculateNodeContentHeight(
  title: string,
  description: string,
  zoomLevel: number,
  nodeWidth: number,
  padding: number = 32,
  tags: string[] = [],
  hasWaveIndicator: boolean = false
): number {
  const contentWidth = nodeWidth - padding
  const fontSizes = FONT_SIZE_MAP[zoomLevel as keyof typeof FONT_SIZE_MAP] || FONT_SIZE_MAP[1]

  const availableContentWidth = hasWaveIndicator ? contentWidth - 40 : contentWidth

  const titleDimensions = measureText({
    text: title,
    fontSize: fontSizes.title,
    fontWeight: FONT_WEIGHT_MAP.title,
    maxWidth: availableContentWidth,
    lineHeight: 1.3
  })

  let totalHeight = titleDimensions.height

  const shouldShowDescription = zoomLevel === 2 && description && description.trim()
  const shouldShowTags = (zoomLevel === 2 || !shouldShowDescription) && tags && tags.length > 0

  if (shouldShowTags) {
    totalHeight += 8
    totalHeight += 20
  }

  if (shouldShowDescription) {
    totalHeight += 8
    const descriptionDimensions = measureText({
      text: description,
      fontSize: fontSizes.description,
      fontWeight: FONT_WEIGHT_MAP.description,
      maxWidth: availableContentWidth,
      lineHeight: 1.5
    })
    totalHeight += descriptionDimensions.height
  }

  // Top + bottom padding (p-4 = 16px each)
  totalHeight += padding

  return Math.max(totalHeight, 60)
}
