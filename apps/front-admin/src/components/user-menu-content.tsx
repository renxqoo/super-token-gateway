import { Link } from '@tanstack/react-router'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@gateway/console-ui/ui/dropdown-menu'
import { LogOut, ShieldCheck } from 'lucide-react'
import { type AdminUser } from '@/stores/auth-store'

type UserMenuContentProps = { user: AdminUser; onSignOut: () => void }

export function UserMenuContent({ user, onSignOut }: UserMenuContentProps) {
  return (
    <>
      <DropdownMenuLabel className='font-normal'>
        <p className='truncate text-sm font-medium'>
          {user.name || user.email}
        </p>
        <p className='truncate text-xs text-muted-foreground'>{user.email}</p>
      </DropdownMenuLabel>
      <DropdownMenuSeparator />
      <DropdownMenuItem asChild>
        <Link to='/account'>
          <ShieldCheck /> 会话与账号
        </Link>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant='destructive' onSelect={onSignOut}>
        <LogOut /> 退出登录
      </DropdownMenuItem>
    </>
  )
}
