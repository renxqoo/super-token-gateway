import { useState } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@gateway/console-ui/ui/dropdown-menu'
import { useAuthStore } from '@/stores/auth-store'
import { SignOutDialog } from '@/components/sign-out-dialog'
import { UserMenuContent } from '@/components/user-menu-content'

function deriveInitials(name: string | undefined, email: string): string {
  const source = (name?.trim() || email).trim()
  const parts = source.split(/\s+/).filter(Boolean)
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase()
  }
  return source.slice(0, 2).toUpperCase()
}

export function ProfileDropdown() {
  const [signingOut, setSigningOut] = useState(false)
  const user = useAuthStore((state) => state.session?.user)
  if (!user) return null

  const initials = deriveInitials(user.name, user.email)

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type='button'
            aria-label='账号菜单'
            className='hover-surface-muted flex h-9 items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] ps-1.5 pe-3 transition-colors'
          >
            <span className='flex size-6 shrink-0 items-center justify-center rounded-md bg-[var(--brand-primary)] text-[11px] font-bold text-white'>
              {initials}
            </span>
            <span className='hidden max-w-36 truncate text-[12.5px] font-medium text-[var(--text-primary)] sm:inline'>
              {user.name || user.email}
            </span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className='w-56' align='end'>
          <UserMenuContent user={user} onSignOut={() => setSigningOut(true)} />
        </DropdownMenuContent>
      </DropdownMenu>
      <SignOutDialog open={signingOut} onOpenChange={setSigningOut} />
    </>
  )
}
