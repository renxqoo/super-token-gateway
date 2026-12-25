import React, { useContext } from 'react'
import { QueryClientContext, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { catalogApi, opsApi } from '@/api'
import {
  type BrandPreset,
  useTheme,
} from '@gateway/console-ui/context/theme-provider'
import { Badge } from '@gateway/console-ui/ui/badge'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@gateway/console-ui/ui/command'
import { ScrollArea } from '@gateway/console-ui/ui/scroll-area'
import {
  ArrowRight,
  Building2,
  ChevronRight,
  Cpu,
  Laptop,
  Moon,
  Palette,
  Sun,
} from 'lucide-react'
import { useSearch } from '@/context/search-provider'
import { navGroups } from './layout/data/nav-groups'

const BRAND_COMMANDS: readonly { key: BrandPreset; label: string }[] = [
  { key: 'indigo', label: '珍珠靛紫 (Indigo)' },
  { key: 'cobalt', label: '星海蔚蓝 (Cobalt)' },
  { key: 'teal', label: '暖石翠青 (Teal)' },
]

function CommandMenuEntities({
  open,
  onNavigateModel,
  onNavigateOrg,
}: {
  open: boolean
  onNavigateModel: (publicId: string) => void
  onNavigateOrg: (name: string) => void
}) {
  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
    enabled: open,
    staleTime: 30_000,
    retry: false,
  })

  const orgsQuery = useQuery({
    queryKey: ['admin-orgs', 'command'],
    queryFn: () => opsApi.listOrgs({ limit: 50 }),
    enabled: open,
    staleTime: 30_000,
    retry: false,
  })

  const models = modelsQuery.data?.items ?? []
  const orgs = orgsQuery.data?.items ?? []

  return (
    <>
      {models.length > 0 && (
        <>
          <CommandSeparator />
          <CommandGroup heading='模型'>
            {models.map((model) => (
              <CommandItem
                key={model.id}
                value={`模型 ${model.display_name} ${model.public_id} ${model.provider_family}`}
                onSelect={() => onNavigateModel(model.public_id)}
              >
                <Cpu className='size-3.5 text-[var(--text-muted)]' />
                <span className='truncate font-medium'>
                  {model.display_name}
                </span>
                <span className='font-mono-tabular truncate text-[11.5px] text-[var(--text-muted)]'>
                  {model.public_id}
                </span>
                <Badge
                  variant='outline'
                  className='ms-auto shrink-0 text-[10.5px]'
                >
                  {model.provider_family}
                </Badge>
              </CommandItem>
            ))}
          </CommandGroup>
        </>
      )}
      {orgs.length > 0 && (
        <>
          <CommandSeparator />
          <CommandGroup heading='客户与组织'>
            {orgs.map((org) => (
              <CommandItem
                key={org.id}
                value={`组织 客户 ${org.name} ${org.slug} ${org.owner_email ?? ''} ${org.id}`}
                onSelect={() => onNavigateOrg(org.name)}
              >
                <Building2 className='size-3.5 text-[var(--text-muted)]' />
                <span className='truncate font-medium'>{org.name}</span>
                <span className='font-mono-tabular truncate text-[11.5px] text-[var(--text-muted)]'>
                  {org.slug}
                </span>
                <Badge
                  variant='secondary'
                  className='ms-auto shrink-0 text-[10.5px]'
                >
                  {org.kind === 'PERSONAL' ? '个人' : '组织'} ·{' '}
                  {org.settlement_currency}
                </Badge>
              </CommandItem>
            ))}
          </CommandGroup>
        </>
      )}
    </>
  )
}

export function CommandMenu() {
  const navigate = useNavigate()
  const { setTheme, setBrand } = useTheme()
  const { open, setOpen } = useSearch()
  const queryClient = useContext(QueryClientContext)

  const runCommand = React.useCallback(
    (command: () => unknown) => {
      setOpen(false)
      command()
    },
    [setOpen]
  )

  return (
    <CommandDialog modal open={open} onOpenChange={setOpen}>
      <CommandInput placeholder='搜索页面、模型、组织或命令…' />
      <CommandList>
        <ScrollArea type='hover' className='h-80 pe-1'>
          <CommandEmpty>没有匹配的页面、模型、组织或命令</CommandEmpty>
          {navGroups.map((group) => (
            <CommandGroup key={group.title} heading={group.title}>
              {group.items.map((navItem, i) => {
                if (navItem.url) {
                  return (
                    <CommandItem
                      key={`${navItem.url}-${i}`}
                      value={navItem.title}
                      onSelect={() => {
                        runCommand(() => navigate({ to: navItem.url }))
                      }}
                    >
                      <div className='flex size-4 items-center justify-center'>
                        <ArrowRight className='size-2.5 text-[var(--text-muted)]' />
                      </div>
                      {navItem.title}
                    </CommandItem>
                  )
                }

                return navItem.items?.map((subItem, j) => (
                  <CommandItem
                    key={`${navItem.title}-${subItem.url}-${j}`}
                    value={`${navItem.title} ${subItem.title}`}
                    onSelect={() => {
                      runCommand(() => navigate({ to: subItem.url }))
                    }}
                  >
                    <div className='flex size-4 items-center justify-center'>
                      <ArrowRight className='size-2.5 text-[var(--text-muted)]' />
                    </div>
                    {navItem.title} <ChevronRight /> {subItem.title}
                  </CommandItem>
                ))
              })}
            </CommandGroup>
          ))}
          {queryClient && (
            <CommandMenuEntities
              open={open}
              onNavigateModel={(publicId) =>
                runCommand(() =>
                  navigate({
                    to: '/models',
                    search: { q: publicId },
                  })
                )
              }
              onNavigateOrg={(name) =>
                runCommand(() =>
                  navigate({
                    to: '/orgs',
                    search: { q: name },
                  })
                )
              }
            />
          )}
          <CommandSeparator />
          <CommandGroup heading='主题'>
            <CommandItem onSelect={() => runCommand(() => setTheme('light'))}>
              <Sun /> <span>浅色</span>
            </CommandItem>
            <CommandItem onSelect={() => runCommand(() => setTheme('dark'))}>
              <Moon className='scale-90' />
              <span>深色</span>
            </CommandItem>
            <CommandItem onSelect={() => runCommand(() => setTheme('system'))}>
              <Laptop />
              <span>跟随系统</span>
            </CommandItem>
          </CommandGroup>
          {typeof setBrand === 'function' && (
            <>
              <CommandSeparator />
              <CommandGroup heading='品牌主题色'>
                {BRAND_COMMANDS.map((item) => (
                  <CommandItem
                    key={item.key}
                    onSelect={() => runCommand(() => setBrand(item.key))}
                  >
                    <Palette className='size-3.5' />
                    <span>{item.label}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </>
          )}
        </ScrollArea>
      </CommandList>
      <div className='flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5 py-2 text-[11.5px] text-[var(--text-muted)]'>
        <span>↑↓ 选择 · ↵ 打开 · ESC 关闭</span>
        <span className='font-mono-tabular'>⌘K 全局指令</span>
      </div>
    </CommandDialog>
  )
}
