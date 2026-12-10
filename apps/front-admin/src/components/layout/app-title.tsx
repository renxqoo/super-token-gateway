import { Link } from '@tanstack/react-router'
import { Logo } from '@/assets/logo'
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'

export function AppTitle() {
  const { setOpenMobile } = useSidebar()
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton size='lg' asChild tooltip='Super Token Gateway'>
          <Link to='/' onClick={() => setOpenMobile(false)}>
            <Logo className='size-6 shrink-0' />
            <div className='grid flex-1 text-start text-sm leading-tight'>
              <span className='truncate font-bold'>Super Token Gateway</span>
              <span className='truncate text-xs'>平台管理后台</span>
            </div>
          </Link>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
