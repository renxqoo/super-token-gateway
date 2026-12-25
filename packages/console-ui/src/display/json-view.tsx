import { Copy } from 'lucide-react'
import { toast } from 'sonner'
import { prettyJson } from '../lib/json'
import { cn } from '../lib/utils'

export type JsonViewProps = {
  value: unknown
  title?: string
  compact?: boolean
  className?: string
}

export function JsonView({
  value,
  title,
  compact = false,
  className,
}: JsonViewProps) {
  const formatted = prettyJson(value)

  if (compact) {
    return (
      <pre
        tabIndex={0}
        className={cn(
          'max-h-96 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs break-all whitespace-pre-wrap',
          className
        )}
      >
        {formatted}
      </pre>
    )
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(formatted)
      toast.success('已复制 JSON')
    } catch {
      toast.error('复制失败，请手动选择复制')
    }
  }

  return (
    <div
      className={cn(
        'overflow-hidden rounded-xl border border-[#1f2937] bg-[var(--bg-code)] text-[#e5e7eb]',
        className
      )}
    >
      <div className='flex items-center justify-between border-b border-white/10 px-3.5 py-2 text-[11.5px]'>
        <span className='font-mono-tabular text-gray-300'>
          {title ?? 'JSON Payload'}
        </span>
        <button
          type='button'
          onClick={() => void handleCopy()}
          className='inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-indigo-300 transition-colors hover:bg-white/10'
        >
          <Copy className='size-3' />
          <span>复制 JSON</span>
        </button>
      </div>
      <pre
        tabIndex={0}
        className='font-mono-tabular max-h-96 overflow-auto p-3.5 text-[12px] leading-[19px] break-all whitespace-pre-wrap text-[#e5e7eb]'
      >
        {formatted}
      </pre>
    </div>
  )
}
