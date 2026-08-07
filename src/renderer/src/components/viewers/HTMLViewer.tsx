interface HTMLViewerProps {
  content: string
}

export function HTMLViewer({ content }: HTMLViewerProps) {
  // Extract body content if full HTML document
  let processedContent = content
  if (content.includes('<!DOCTYPE') || content.includes('<html')) {
    const parser = new DOMParser()
    const doc = parser.parseFromString(content, 'text/html')
    // Remove style tags to prevent CSS leaking
    doc.querySelectorAll('style').forEach((el) => el.remove())
    processedContent = doc.body?.innerHTML || content
  }

  return (
    <div className="max-w-3xl mx-auto p-8">
      <div
        className="prose prose-sm dark:prose-invert max-w-none"
        style={{ lineHeight: 1.75 }}
        dangerouslySetInnerHTML={{ __html: processedContent }}
      />
    </div>
  )
}
