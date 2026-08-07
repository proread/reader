import { useEffect, useState } from 'react'

interface AskAboutSelectionToastProps {
  visible: boolean
  onDismiss: () => void
}

export function AskAboutSelectionToast({ visible, onDismiss }: AskAboutSelectionToastProps) {
  const [show, setShow] = useState(false)

  useEffect(() => {
    if (visible) {
      setShow(true)
      const timer = setTimeout(() => {
        setShow(false)
        onDismiss()
      }, 4000)
      return () => clearTimeout(timer)
    } else {
      setShow(false)
    }
  }, [visible, onDismiss])

  if (!show) return null

  return (
    <div
      style={{
        position: 'fixed',
        bottom: 24,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 9999,
        background: 'var(--card)',
        border: '1px solid var(--border)',
        borderRadius: 8,
        padding: '8px 16px',
        boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
        fontSize: 12,
        color: 'var(--foreground)',
        display: 'flex',
        gap: 16,
        alignItems: 'center',
      }}
    >
      <span>Text copied!</span>
      <span style={{ color: 'var(--muted-foreground)' }}>
        <kbd style={{ padding: '1px 4px', borderRadius: 3, background: 'var(--muted)', fontSize: 11 }}>⌘⇧A</kbd> Ask
      </span>
      <span style={{ color: 'var(--muted-foreground)' }}>
        <kbd style={{ padding: '1px 4px', borderRadius: 3, background: 'var(--muted)', fontSize: 11 }}>⌘⇧S</kbd> Summarize
      </span>
    </div>
  )
}
