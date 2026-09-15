/**
 * App-wide toast: replaces window.alert() for error/status messages so the
 * renderer never blocks (alert freezes the event loop, including PTY output).
 * Fire-and-forget from anywhere; App.tsx listens and renders its existing
 * notice card. Errors auto-dismiss; sticky notices stay until "Got it".
 */
export interface ToastPayload {
  title: string
  body?: string
  /** ms until auto-dismiss; 0/undefined = sticky. */
  timeout?: number
}

const EVENT = 'proread-toast'

export function showToast(title: string, body = '', timeout = 8000): void {
  window.dispatchEvent(new CustomEvent<ToastPayload>(EVENT, { detail: { title, body, timeout } }))
}

export function onToast(cb: (t: ToastPayload) => void): () => void {
  const handler = (e: Event) => cb((e as CustomEvent<ToastPayload>).detail)
  window.addEventListener(EVENT, handler)
  return () => window.removeEventListener(EVENT, handler)
}
