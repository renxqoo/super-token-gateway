import { useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

type RowAction = {
  label: string
  onSelect: () => void
  destructive?: boolean
  disabled?: boolean
  title?: string
}

type RowActionsProps = { actions: RowAction[] }

export function RowActions({ actions }: RowActionsProps) {
  const [open, setOpen] = useState(false)
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button size='icon' variant='ghost' aria-label='更多操作'>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      {open && (
        <DropdownMenuContent align='end'>
          {actions.map(({ label, onSelect, destructive, disabled, title }) => (
            <DropdownMenuItem
              key={label}
              disabled={disabled}
              title={title}
              variant={destructive ? 'destructive' : 'default'}
              onSelect={onSelect}
            >
              {label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  )
}
