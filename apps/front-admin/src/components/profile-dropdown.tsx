import { useState } from 'react'
import { useAuthStore } from '@/stores/auth-store'
import { getDisplayNameInitials } from '@/lib/utils'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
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
            size='icon'
            className='rounded-full'
            aria-label='账号菜单'
          >
            <Avatar className='size-8'>
              <AvatarFallback>
                {getDisplayNameInitials(user.display_name)}
              </AvatarFallback>
            </Avatar>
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
