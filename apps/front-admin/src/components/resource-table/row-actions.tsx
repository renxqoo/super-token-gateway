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
}

type RowActionsProps = { actions: RowAction[] }

export function RowActions({ actions }: RowActionsProps) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button size='icon' variant='ghost' aria-label='更多操作'>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end'>
        {actions.map(({ label, onSelect, destructive, disabled }) => (
          <DropdownMenuItem
            key={label}
            disabled={disabled}
            variant={destructive ? 'destructive' : 'default'}
            onSelect={onSelect}
          >
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
