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
      <SheetContent className='w-full overflow-y-auto sm:max-w-2xl'>
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description ?? '查看完整记录'}</SheetDescription>
        </SheetHeader>
        <div className='space-y-6 px-4 pb-6'>{children}</div>
      </SheetContent>
    </Sheet>
  )
}
