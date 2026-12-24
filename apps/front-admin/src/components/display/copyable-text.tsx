import { Copy } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'

type CopyableTextProps = {
  value: string | null | undefined
  label?: string
  className?: string
}

async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value)
    toast.success('已复制')
  } catch {
    toast.error('复制失败，请手动选择文本复制')
  }
}

export function CopyableText({ value, label, className }: CopyableTextProps) {
  if (!value) return <span className='text-[var(--text-muted)]'>—</span>
  return (
    <span className='inline-flex max-w-full items-center gap-1'>
      <span
        title={value}
        className={cn(
          'max-w-44 truncate',
          !label && 'font-mono-tabular text-[12px]',
          className
        )}
      >
        {label ?? value}
      </span>
      <Button
        type='button'
        size='icon'
        variant='ghost'
        className='size-6 shrink-0 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)]'
        aria-label={`复制 ${value}`}
        onClick={() => void copyText(value)}
      >
        <Copy className='size-3' />
      </Button>
    </span>
  )
}
