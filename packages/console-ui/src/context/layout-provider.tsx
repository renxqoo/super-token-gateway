import { createContext, useContext, useState } from 'react'
import { getCookie, setCookie } from '../lib/cookies'

export type Collapsible = 'offcanvas' | 'icon' | 'none'
export type Variant = 'inset' | 'sidebar' | 'floating'

const LAYOUT_COOKIE_MAX_AGE = 60 * 60 * 24 * 7
const DEFAULT_VARIANT: Variant = 'sidebar'
const DEFAULT_COLLAPSIBLE: Collapsible = 'icon'

function parseCollapsible(
  raw: string | undefined,
  fallback: Collapsible
): Collapsible {
  if (raw === 'offcanvas' || raw === 'icon' || raw === 'none') return raw
  return fallback
}

function parseVariant(raw: string | undefined, fallback: Variant): Variant {
  if (raw === 'sidebar' || raw === 'inset' || raw === 'floating') return raw
  return fallback
}

type LayoutContextType = {
  resetLayout: () => void
  defaultCollapsible: Collapsible
  collapsible: Collapsible
  setCollapsible: (collapsible: Collapsible) => void
  defaultVariant: Variant
  variant: Variant
  setVariant: (variant: Variant) => void
}

const LayoutContext = createContext<LayoutContextType | null>(null)

export type LayoutProviderProps = {
  children: React.ReactNode
  defaultVariant?: Variant
  defaultCollapsible?: Collapsible
  storageKeyPrefix?: string
}

export function LayoutProvider({
  children,
  defaultVariant = DEFAULT_VARIANT,
  defaultCollapsible = DEFAULT_COLLAPSIBLE,
  storageKeyPrefix = '',
}: LayoutProviderProps) {
  const collapsibleKey = `${storageKeyPrefix}layout_collapsible`
  const variantKey = `${storageKeyPrefix}layout_variant`

  const [collapsible, _setCollapsible] = useState<Collapsible>(() =>
    parseCollapsible(getCookie(collapsibleKey), defaultCollapsible)
  )

  const [variant, _setVariant] = useState<Variant>(() =>
    parseVariant(getCookie(variantKey), defaultVariant)
  )

  const setCollapsible = (newCollapsible: Collapsible) => {
    _setCollapsible(newCollapsible)
    setCookie(collapsibleKey, newCollapsible, LAYOUT_COOKIE_MAX_AGE)
  }

  const setVariant = (newVariant: Variant) => {
    _setVariant(newVariant)
    setCookie(variantKey, newVariant, LAYOUT_COOKIE_MAX_AGE)
  }

  const resetLayout = () => {
    setCollapsible(defaultCollapsible)
    setVariant(defaultVariant)
  }

  const contextValue: LayoutContextType = {
    resetLayout,
    defaultCollapsible,
    collapsible,
    setCollapsible,
    defaultVariant,
    variant,
    setVariant,
  }

  return <LayoutContext value={contextValue}>{children}</LayoutContext>
}

export function useLayout() {
  const context = useContext(LayoutContext)
  if (!context) {
    throw new Error('useLayout must be used within a LayoutProvider')
  }
  return context
}
