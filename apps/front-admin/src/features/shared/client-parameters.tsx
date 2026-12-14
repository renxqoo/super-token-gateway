import { type RequestDiagnosticSummary } from '@/api/finance'

type Props = { parameters: RequestDiagnosticSummary['client_parameters'] }

function priority(key: string) {
  if (
    /^(max_tokens|max_completion_tokens|max_output_tokens)$/.test(key) ||
    /\.(maxOutputTokens|max_output_tokens)$/.test(key)
  )
    return 0
  if (key === 'stream') return 1
  return 2
}

function parameterLabels(parameters: Props['parameters']) {
  return Object.entries(parameters ?? {})
    .sort(([a], [b]) => priority(a) - priority(b) || a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
}

export function ClientParameterPreview({ parameters }: Props) {
  const labels = parameterLabels(parameters)
  if (!labels.length) return null
  return (
    <div
      className='max-w-72 font-mono text-xs break-words whitespace-normal text-muted-foreground'
      title={labels.join('\n')}
    >
      {labels.slice(0, 2).join(' · ')}
      {labels.length > 2 && ` +${labels.length - 2}`}
    </div>
  )
}

export function ClientParameters({ parameters }: Props) {
  const labels = parameterLabels(parameters)
  if (!labels.length) return null
  return (
    <section className='space-y-2' aria-label='客户端参数'>
      <h3 className='font-medium'>客户端参数</h3>
      <ul className='flex flex-wrap gap-2'>
        {labels.map((label) => (
          <li
            key={label}
            className='rounded bg-muted px-2 py-1 font-mono text-xs break-all'
          >
            {label}
          </li>
        ))}
      </ul>
    </section>
  )
}
