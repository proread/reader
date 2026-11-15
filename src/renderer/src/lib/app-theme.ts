import { useEffect, useState } from 'react'

// Proread's dark themes (class on <html>, see globals.css).
export const DARK_THEME_CLASSES = ['dark', 'soft-dark', 'ghostty']

export const appIsDark = (): boolean =>
  DARK_THEME_CLASSES.some((c) => document.documentElement.classList.contains(c))

/** Whether the app's current theme is dark; follows theme switches live. */
export function useAppIsDark(): boolean {
  const [dark, setDark] = useState(appIsDark)
  useEffect(() => {
    const obs = new MutationObserver(() => setDark(appIsDark()))
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => obs.disconnect()
  }, [])
  return dark
}
