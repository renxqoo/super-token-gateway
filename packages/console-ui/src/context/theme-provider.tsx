import { createContext, useContext, useEffect, useState } from 'react'
import { getCookie, removeCookie, setCookie } from '../lib/cookies'

export type Theme = 'dark' | 'light' | 'system'
export type ResolvedTheme = Exclude<Theme, 'system'>
export type BrandPreset = 'indigo' | 'cobalt' | 'teal'

const DEFAULT_THEME: Theme = 'system'
const DEFAULT_BRAND: BrandPreset = 'indigo'
const DEFAULT_STORAGE_PREFIX = 'vite-ui'
const THEME_COOKIE_MAX_AGE = 60 * 60 * 24 * 365

function readPersistedValue(key: string): string | undefined {
  try {
    const stored = window.localStorage.getItem(key)
    if (stored) return stored
  } catch {
    return getCookie(key)
  }
  return getCookie(key)
}

function writePersistedValue(key: string, value: string): void {
  setCookie(key, value, THEME_COOKIE_MAX_AGE)
  try {
    window.localStorage.setItem(key, value)
  } catch {
    return
  }
}

function removePersistedValue(key: string): void {
  removeCookie(key)
  try {
    window.localStorage.removeItem(key)
  } catch {
    return
  }
}

function parseTheme(value: string | undefined, fallback: Theme): Theme {
  if (value === 'dark' || value === 'light' || value === 'system') return value
  return fallback
}

function parseBrandPreset(
  value: string | undefined,
  fallback: BrandPreset = DEFAULT_BRAND
): BrandPreset {
  if (value === 'cobalt' || value === 'teal' || value === 'indigo') return value
  return fallback
}

function readSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light'
}

export type ThemeProviderProps = {
  children: React.ReactNode
  defaultTheme?: Theme
  defaultBrand?: BrandPreset
  storagePrefix?: string
  storageKey?: string
  brandStorageKey?: string
}

type ThemeProviderState = {
  defaultTheme: Theme
  resolvedTheme: ResolvedTheme
  theme: Theme
  setTheme: (theme: Theme) => void
  resetTheme: () => void
  brand: BrandPreset
  setBrand: (brand: BrandPreset) => void
  resetBrand: () => void
}

const initialState: ThemeProviderState = {
  defaultTheme: DEFAULT_THEME,
  resolvedTheme: 'light',
  theme: DEFAULT_THEME,
  setTheme: () => null,
  resetTheme: () => null,
  brand: DEFAULT_BRAND,
  setBrand: () => null,
  resetBrand: () => null,
}

const ThemeContext = createContext<ThemeProviderState>(initialState)

export function ThemeProvider({
  children,
  defaultTheme = DEFAULT_THEME,
  defaultBrand = DEFAULT_BRAND,
  storagePrefix = DEFAULT_STORAGE_PREFIX,
  storageKey,
  brandStorageKey,
  ...props
}: ThemeProviderProps) {
  const effectiveThemeKey = storageKey ?? `${storagePrefix}-theme`
  const effectiveBrandKey = brandStorageKey ?? `${storagePrefix}-brand`

  const [theme, _setTheme] = useState<Theme>(() =>
    parseTheme(readPersistedValue(effectiveThemeKey), defaultTheme)
  )
  const [brand, _setBrand] = useState<BrandPreset>(() =>
    parseBrandPreset(readPersistedValue(effectiveBrandKey), defaultBrand)
  )
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() =>
    readSystemTheme()
  )

  const resolvedTheme: ResolvedTheme = theme === 'system' ? systemTheme : theme

  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
    const handleChange = () => {
      setSystemTheme(mediaQuery.matches ? 'dark' : 'light')
    }
    mediaQuery.addEventListener('change', handleChange)
    return () => mediaQuery.removeEventListener('change', handleChange)
  }, [])

  useEffect(() => {
    const root = window.document.documentElement
    root.classList.remove('light', 'dark')
    root.classList.add(resolvedTheme)
    root.dataset.theme = resolvedTheme
  }, [resolvedTheme])

  useEffect(() => {
    window.document.documentElement.dataset.brand = brand
  }, [brand])

  const setTheme = (nextTheme: Theme) => {
    writePersistedValue(effectiveThemeKey, nextTheme)
    _setTheme(nextTheme)
  }

  const resetTheme = () => {
    removePersistedValue(effectiveThemeKey)
    _setTheme(defaultTheme)
  }

  const setBrand = (nextBrand: BrandPreset) => {
    writePersistedValue(effectiveBrandKey, nextBrand)
    _setBrand(nextBrand)
  }

  const resetBrand = () => {
    removePersistedValue(effectiveBrandKey)
    _setBrand(defaultBrand)
  }

  const contextValue = {
    defaultTheme,
    resolvedTheme,
    resetTheme,
    theme,
    setTheme,
    brand,
    setBrand,
    resetBrand,
  }

  return (
    <ThemeContext value={contextValue} {...props}>
      {children}
    </ThemeContext>
  )
}

export const useTheme = () => {
  const context = useContext(ThemeContext)
  if (!context) throw new Error('useTheme must be used within a ThemeProvider')
  return context
}
