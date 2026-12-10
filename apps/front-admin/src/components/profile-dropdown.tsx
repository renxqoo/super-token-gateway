import { useState } from 'react'
import { Shield } from 'lucide-react'
import { useAuthStore } from '@/stores/auth-store'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { SignOutDialog } from '@/components/sign-out-dialog'
import { UserMenuContent } from '@/components/user-menu-content'

export function ProfileDropdown() {
  const [signingOut, setSigningOut] = useState(false)
  const user = useAuthStore((state) => state.session?.user)
  if (!user) return null

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant='ghost'
            size='sm'
            className='gap-2 rounded-full px-2.5'
            aria-label='账号菜单'
          >
            <span className='flex size-6 items-center justify-center rounded-full bg-muted text-muted-foreground'>
              <Shield className='size-3.5' />
            </span>
            <span className='hidden max-w-36 truncate text-xs font-medium sm:inline'>
              {user.display_name || user.email}
            </span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className='w-56' align='end'>
          <UserMenuContent user={user} onSignOut={() => setSigningOut(true)} />
        </DropdownMenuContent>
      </DropdownMenu>
      <SignOutDialog open={signingOut} onOpenChange={setSigningOut} />
    </>
  )
}
