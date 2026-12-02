import { prettyJson } from '@/lib/json'
import { cn } from '@/lib/utils'

type JsonViewProps = { value: unknown; className?: string }

export function JsonView({ value, className }: JsonViewProps) {
  return (
    <pre
      tabIndex={0}
      className={cn(
        'max-h-96 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs break-all whitespace-pre-wrap',
        className
      )}
    >
      {prettyJson(value)}
    </pre>
  )
}
