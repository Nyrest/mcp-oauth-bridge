import { createContext, useContext, useSyncExternalStore } from 'react'

export type Theme = 'light' | 'dark' | 'system'
export const ThemeContext = createContext<{ theme: Theme; change: (theme: Theme) => void } | null>(
  null,
)
export function useTheme() {
  const value = useContext(ThemeContext)
  if (!value) {
    throw new Error('Missing theme provider')
  }
  return value
}

const mobile = '(max-width: 767px)'
function subscribe(onChange: () => void) {
  const media = matchMedia(mobile)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}

export function useMobile() {
  return useSyncExternalStore(
    subscribe,
    () => matchMedia(mobile).matches,
    () => false,
  )
}
