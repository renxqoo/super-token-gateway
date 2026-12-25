import * as React from 'react'
import * as TabsPrimitive from '@radix-ui/react-tabs'
import { cn } from '../lib/utils'

type TabsVariant = 'underline' | 'segmented'

const TabsVariantContext = React.createContext<TabsVariant>('segmented')

function Tabs({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot='tabs'
      className={cn('flex flex-col gap-3', className)}
      {...props}
    />
  )
}

function TabsList({
  className,
  variant = 'segmented',
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> & {
  variant?: TabsVariant
}) {
  return (
    <TabsVariantContext.Provider value={variant}>
      <TabsPrimitive.List
        data-slot='tabs-list'
        data-variant={variant}
        className={cn(
          variant === 'underline'
            ? 'inline-flex w-full items-center gap-6 border-b border-[var(--border-subtle)] bg-transparent p-0 text-[var(--text-secondary)]'
            : 'inline-flex h-9 w-fit items-center justify-center gap-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-0.5 text-[var(--text-secondary)]',
          className
        )}
        {...props}
      />
    </TabsVariantContext.Provider>
  )
}

function TabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  const variant = React.useContext(TabsVariantContext)
  return (
    <TabsPrimitive.Trigger
      data-slot='tabs-trigger'
      data-variant={variant}
      className={cn(
        variant === 'underline'
          ? "relative -mb-px inline-flex items-center justify-center gap-1.5 rounded-t-md border-b-2 border-transparent px-1 pb-2.5 text-[13.5px] font-medium whitespace-nowrap text-[var(--text-secondary)] transition-colors outline-none hover:text-[var(--text-primary)] focus-visible:bg-[var(--brand-soft)]/50 focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]/35 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 data-[state=active]:border-[var(--brand-text)] data-[state=active]:font-semibold data-[state=active]:text-[var(--brand-text)] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          : "inline-flex h-full flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-3 py-1 text-[12.5px] font-medium whitespace-nowrap text-[var(--text-secondary)] transition-[color,background-color,box-shadow] outline-none hover:text-[var(--text-primary)] focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]/35 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 data-[state=active]:border-[var(--tab-active-border)] data-[state=active]:bg-[var(--tab-active-bg)] data-[state=active]:font-semibold data-[state=active]:text-[var(--tab-active-text)] data-[state=active]:shadow-xs [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    />
  )
}

function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot='tabs-content'
      className={cn('flex-1 outline-none', className)}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent }
