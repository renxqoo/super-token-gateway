import { cn } from '@gateway/console-ui/lib/utils'
import { SearchIcon } from 'lucide-react'
import { useSearch } from '@/context/search-provider'

export function Search({
  className = '',
  placeholder = '搜索页面、模型、组织或命令…',
  ...props
}: React.ComponentProps<'button'> & { placeholder?: string }) {
  const { setOpen } = useSearch()
  return (
    <button
      {...props}
      type='button'
      className={cn(
        'flex h-9 w-44 items-center justify-between gap-2 rounded-lg border border-transparent bg-[var(--bg-surface-muted)] px-3 text-[12.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-subtle)] hover:text-[var(--text-primary)] lg:w-64 xl:w-72',
        className
      )}
      aria-keyshortcuts='Meta+K Control+K'
      onClick={() => setOpen(true)}
    >
      <span className='flex min-w-0 items-center gap-2'>
        <SearchIcon
          aria-hidden='true'
          className='size-3.5 shrink-0 text-[var(--text-muted)]'
        />
        <span className='truncate'>{placeholder}</span>
      </span>
      <kbd className='font-mono-tabular hidden shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] sm:inline-block'>
        ⌘K
      </kbd>
    </button>
  )
}
