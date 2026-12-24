import { type ReactNode } from 'react'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'

type DetailSheetProps = {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  children: ReactNode
}

export function DetailSheet({
  open,
  onClose,
  title,
  description,
  children,
}: DetailSheetProps) {
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent className='w-full p-0 sm:max-w-[640px]'>
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description ?? '查看完整记录'}</SheetDescription>
        </SheetHeader>
        <div className='flex-1 space-y-5 overflow-y-auto overscroll-contain px-6 py-5'>
          {children}
        </div>
      </SheetContent>
    </Sheet>
  )
}
