import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { getCookie, removeCookie, setCookie } from '@/lib/cookies'

export type Theme = 'dark' | 'light' | 'system'
export type ResolvedTheme = Exclude<Theme, 'system'>
export type BrandPreset = 'indigo' | 'cobalt' | 'teal'

const DEFAULT_THEME: Theme = 'system'
const DEFAULT_BRAND: BrandPreset = 'indigo'
const THEME_COOKIE_NAME = 'vite-ui-theme'
const BRAND_COOKIE_NAME = 'vite-ui-brand'
const THEME_COOKIE_MAX_AGE = 60 * 60 * 24 * 365

function parseBrandPreset(value: string | undefined): BrandPreset {
  if (value === 'cobalt' || value === 'teal' || value === 'indigo') return value
  return DEFAULT_BRAND
}

type ThemeProviderProps = {
  children: React.ReactNode
  defaultTheme?: Theme
  defaultBrand?: BrandPreset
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
  storageKey = THEME_COOKIE_NAME,
  brandStorageKey = BRAND_COOKIE_NAME,
  ...props
}: ThemeProviderProps) {
  const [theme, _setTheme] = useState<Theme>(
    () => (getCookie(storageKey) as Theme) || defaultTheme
  )
  const [brand, _setBrand] = useState<BrandPreset>(() =>
    parseBrandPreset(getCookie(brandStorageKey) ?? defaultBrand)
  )

  const resolvedTheme = useMemo((): ResolvedTheme => {
    if (theme === 'system') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
    }
    return theme as ResolvedTheme
  }, [theme])

  useEffect(() => {
    const root = window.document.documentElement
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')

    const applyTheme = (currentResolvedTheme: ResolvedTheme) => {
      root.classList.remove('light', 'dark')
      root.classList.add(currentResolvedTheme)
      root.dataset.theme = currentResolvedTheme
    }

    const handleChange = () => {
      if (theme === 'system') {
        const systemTheme = mediaQuery.matches ? 'dark' : 'light'
        applyTheme(systemTheme)
      }
    }

    applyTheme(resolvedTheme)
    mediaQuery.addEventListener('change', handleChange)
    return () => mediaQuery.removeEventListener('change', handleChange)
  }, [theme, resolvedTheme])

  useEffect(() => {
    window.document.documentElement.dataset.brand = brand
  }, [brand])

  const setTheme = (nextTheme: Theme) => {
    setCookie(storageKey, nextTheme, THEME_COOKIE_MAX_AGE)
    _setTheme(nextTheme)
  }

  const resetTheme = () => {
    removeCookie(storageKey)
    _setTheme(DEFAULT_THEME)
  }

  const setBrand = (nextBrand: BrandPreset) => {
    setCookie(brandStorageKey, nextBrand, THEME_COOKIE_MAX_AGE)
    _setBrand(nextBrand)
  }

  const resetBrand = () => {
    removeCookie(brandStorageKey)
    _setBrand(DEFAULT_BRAND)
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
