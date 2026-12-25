import { type ReactNode } from 'react'
import { cn } from '../lib/utils'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '../ui/sheet'
import { CopyableText } from './copyable-text'

export type DetailSheetSize = 'sm' | 'md' | 'lg' | 'xl'

const SIZE_CLASSES: Record<DetailSheetSize, string> = {
  sm: 'sm:max-w-[540px]',
  md: 'sm:max-w-[600px]',
  lg: 'sm:max-w-[640px]',
  xl: 'sm:max-w-[760px]',
}

export type DetailSheetProps = {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  badge?: ReactNode
  copyableId?: string
  headerActions?: ReactNode
  tabs?: ReactNode
  footer?: ReactNode
  size?: DetailSheetSize
  className?: string
  children: ReactNode
}

export function DetailSheet({
  open,
  onClose,
  title,
  description,
  badge,
  copyableId,
  headerActions,
  tabs,
  footer,
  size = 'md',
  className,
  children,
}: DetailSheetProps) {
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent className={cn('w-full p-0', SIZE_CLASSES[size], className)}>
        <SheetHeader className={cn(tabs && 'pb-0')}>
          <div className='flex flex-wrap items-center gap-2'>
            <SheetTitle>{title}</SheetTitle>
            {badge}
          </div>
          {copyableId && (
            <div className='mt-0.5'>
              <CopyableText
                value={copyableId}
                className='max-w-72 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-2 py-0.5 text-[11.5px] text-[var(--text-secondary)]'
              />
            </div>
          )}
          <SheetDescription>{description ?? '查看完整记录'}</SheetDescription>
          {headerActions && (
            <div className='mt-2 flex flex-wrap items-center gap-2'>
              {headerActions}
            </div>
          )}
          {tabs && <div className='-me-8 mt-2.5'>{tabs}</div>}
        </SheetHeader>
        <div className='flex-1 space-y-5 overflow-y-auto overscroll-contain px-6 py-5'>
          {children}
        </div>
        {footer && <SheetFooter>{footer}</SheetFooter>}
      </SheetContent>
    </Sheet>
  )
}
