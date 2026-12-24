import { useEffect } from 'react'
import { Check, Laptop, Moon, Sun } from 'lucide-react'
import { cn } from '@/lib/utils'
import { type BrandPreset, useTheme } from '@/context/theme-provider'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

const BRAND_OPTIONS: readonly {
  key: BrandPreset
  label: string
  swatch: string
}[] = [
  { key: 'indigo', label: '珍珠靛紫', swatch: '#4F46E5' },
  { key: 'cobalt', label: '钴蓝', swatch: '#2563EB' },
  { key: 'teal', label: '暖石青', swatch: '#0F766E' },
]

export function ThemeSwitch() {
  const { theme, resolvedTheme, setTheme, brand, setBrand } = useTheme()

  useEffect(() => {
    const themeColor = resolvedTheme === 'dark' ? '#0B0F19' : '#FFFFFF'
    const metaThemeColor = document.querySelector("meta[name='theme-color']")
    if (metaThemeColor) metaThemeColor.setAttribute('content', themeColor)
  }, [resolvedTheme])

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type='button'
          aria-label='切换主题与品牌色'
          className='hover-surface-muted relative flex size-9 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]'
        >
          <Sun className='size-4 scale-100 rotate-0 transition-all dark:scale-0 dark:-rotate-90' />
          <Moon className='absolute size-4 scale-0 rotate-90 transition-all dark:scale-100 dark:rotate-0' />
          <span className='sr-only'>切换主题与品牌色</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='end' className='w-44'>
        <DropdownMenuLabel className='text-[11px] font-semibold text-[var(--text-muted)]'>
          外观极性
        </DropdownMenuLabel>
        <DropdownMenuItem onClick={() => setTheme('light')}>
          <Sun className='size-3.5' />
          <span>浅色模式</span>
          <Check
            size={14}
            className={cn(
              'ms-auto text-[var(--brand-primary)]',
              theme !== 'light' && 'hidden'
            )}
          />
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => setTheme('dark')}>
          <Moon className='size-3.5' />
          <span>深色模式</span>
          <Check
            size={14}
            className={cn(
              'ms-auto text-[var(--brand-primary)]',
              theme !== 'dark' && 'hidden'
            )}
          />
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => setTheme('system')}>
          <Laptop className='size-3.5' />
          <span>跟随系统</span>
          <Check
            size={14}
            className={cn(
              'ms-auto text-[var(--brand-primary)]',
              theme !== 'system' && 'hidden'
            )}
          />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className='text-[11px] font-semibold text-[var(--text-muted)]'>
          品牌主题色
        </DropdownMenuLabel>
        {BRAND_OPTIONS.map((item) => (
          <DropdownMenuItem key={item.key} onClick={() => setBrand(item.key)}>
            <span
              className='size-3 shrink-0 rounded-full border border-black/10'
              style={{ backgroundColor: item.swatch }}
            />
            <span>{item.label}</span>
            <Check
              size={14}
              className={cn(
                'ms-auto text-[var(--brand-primary)]',
                brand !== item.key && 'hidden'
              )}
            />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
