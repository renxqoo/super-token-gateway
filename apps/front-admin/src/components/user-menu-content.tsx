import { Link } from '@tanstack/react-router'
import { LogOut, ShieldCheck } from 'lucide-react'
import { type AdminUser } from '@/stores/auth-store'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu'

type UserMenuContentProps = { user: AdminUser; onSignOut: () => void }

export function UserMenuContent({ user, onSignOut }: UserMenuContentProps) {
  return (
    <>
      <DropdownMenuLabel className='font-normal'>
        <p className='truncate text-sm font-medium'>{user.display_name}</p>
        <p className='truncate text-xs text-muted-foreground'>{user.email}</p>
      </DropdownMenuLabel>
      <DropdownMenuSeparator />
      <DropdownMenuItem asChild>
        <Link to='/account'>
          <ShieldCheck /> 账号安全
        </Link>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant='destructive' onSelect={onSignOut}>
        <LogOut /> 退出登录
      </DropdownMenuItem>
    </>
  )
}
