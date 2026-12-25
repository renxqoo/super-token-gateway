import { cn } from '@gateway/console-ui/lib/utils'

type ProviderFamily =
  | 'anthropic'
  | 'openai'
  | 'deepseek'
  | 'google'
  | 'azure'
  | 'bedrock'
  | 'xai'
  | 'mistral'
  | 'qwen'
  | 'openrouter'
  | 'groq'
  | 'ollama'
  | 'generic'

function inferProviderFamily(hint: string | null | undefined): ProviderFamily {
  const raw = (hint ?? '').toLowerCase()
  if (raw.includes('anthropic') || raw.includes('claude')) return 'anthropic'
  if (raw.includes('azure')) return 'azure'
  if (raw.includes('bedrock') || raw.includes('aws')) return 'bedrock'
  if (
    raw.includes('google') ||
    raw.includes('gemini') ||
    raw.includes('vertex') ||
    raw.includes('veo') ||
    raw.includes('imagen')
  ) {
    return 'google'
  }
  if (raw.includes('deepseek')) return 'deepseek'
  if (
    raw.includes('openai') ||
    raw.includes('gpt') ||
    raw.includes('sora') ||
    /^o[134](?:-|$)/.test(raw)
  ) {
    return 'openai'
  }
  if (raw.includes('xai') || raw.includes('grok')) return 'xai'
  if (raw.includes('mistral') || raw.includes('mixtral')) return 'mistral'
  if (
    raw.includes('qwen') ||
    raw.includes('dashscope') ||
    raw.includes('alibaba')
  ) {
    return 'qwen'
  }
  if (raw.includes('openrouter')) return 'openrouter'
  if (raw.includes('groq')) return 'groq'
  if (raw.includes('ollama') || raw.includes('vllm') || raw.includes('local')) {
    return 'ollama'
  }
  return 'generic'
}

const FAMILY_LABELS: Record<ProviderFamily, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  google: 'Google Gemini / Vertex',
  azure: 'Azure OpenAI',
  bedrock: 'AWS Bedrock',
  xai: 'xAI',
  mistral: 'Mistral',
  qwen: 'Qwen',
  openrouter: 'OpenRouter',
  groq: 'Groq',
  ollama: 'Local / Ollama',
  generic: 'AI Provider',
}

type ProviderBadgeProps = {
  provider: string | null | undefined
  size?: 'sm' | 'md'
  className?: string
}

export function ProviderBadge({
  provider,
  size = 'sm',
  className,
}: ProviderBadgeProps) {
  const family = inferProviderFamily(provider)
  const label = FAMILY_LABELS[family]
  const iconSize = size === 'md' ? 14 : 12

  return (
    <span
      title={label}
      className={cn(
        'provider-badge',
        size === 'md' && 'size-6 rounded-md',
        className
      )}
    >
      {family === 'anthropic' && (
        <svg
          aria-hidden='true'
          width={iconSize}
          height={iconSize}
          viewBox='0 0 24 24'
          fill='none'
          stroke='var(--chart-series-4)'
          strokeWidth='2.2'
          strokeLinecap='round'
          strokeLinejoin='round'
        >
          <path d='M5 19 11 5h2l6 14' />
          <path d='M8.2 14h7.6' />
        </svg>
      )}
      {family === 'openai' && (
        <svg
          aria-hidden='true'
          width={iconSize}
          height={iconSize}
          viewBox='0 0 24 24'
          fill='none'
          stroke='var(--text-primary)'
          strokeWidth='2'
          strokeLinecap='round'
          strokeLinejoin='round'
        >
          <polygon points='12 2 20.5 7 20.5 17 12 22 3.5 17 3.5 7 12 2' />
          <circle cx='12' cy='12' r='3' />
        </svg>
      )}
      {family === 'deepseek' && (
        <svg
          aria-hidden='true'
          width={iconSize}
          height={iconSize}
          viewBox='0 0 24 24'
          fill='none'
          stroke='var(--brand-text)'
          strokeWidth='2.1'
          strokeLinecap='round'
          strokeLinejoin='round'
        >
          <path d='M3 14c2.5-4 6-6 9.5-6 3.2 0 5.5 1.8 8.5 4-2.5 3.8-6 6-9.5 6-3 0-5.5-1.5-8.5-4Z' />
          <circle cx='15' cy='11.5' r='1.3' fill='var(--brand-text)' />
        </svg>
      )}
      {family === 'google' && (
        <svg
          aria-hidden='true'
          width={iconSize}
          height={iconSize}
          viewBox='0 0 24 24'
          fill='var(--chart-series-2)'
        >
          <path d='M12 2c.6 5.2 4.8 9.4 10 10-5.2.6-9.4 4.8-10 10-.6-5.2-4.8-9.4-10-10 5.2-.6 9.4-4.8 10-10Z' />
        </svg>
      )}
      {family === 'azure' && (
        <svg
          aria-hidden='true'
          width={iconSize}
          height={iconSize}
          viewBox='0 0 24 24'
          fill='none'
          stroke='var(--status-info)'
          strokeWidth='2.1'
          strokeLinecap='round'
          strokeLinejoin='round'
        >
          <path d='M4 18 11 5h4l5 13h-4.5l-1.3-3.5H8.5' />
        </svg>
      )}
      {family === 'bedrock' && (
        <svg
          aria-hidden='true'
          width={iconSize}
          height={iconSize}
          viewBox='0 0 24 24'
          fill='none'
          stroke='var(--status-warning)'
          strokeWidth='2'
          strokeLinecap='round'
          strokeLinejoin='round'
        >
          <path d='M12 3 20 7.5v9L12 21l-8-4.5v-9L12 3Z' />
          <path d='M12 12 20 7.5M12 12 4 7.5M12 12v9' />
        </svg>
      )}
      {family === 'xai' && (
        <svg
          aria-hidden='true'
          width={iconSize}
          height={iconSize}
          viewBox='0 0 24 24'
          fill='none'
          stroke='var(--text-primary)'
          strokeWidth='2.2'
          strokeLinecap='round'
        >
          <path d='M5 5 19 19M19 5 5 19' />
        </svg>
      )}
      {family === 'mistral' && (
        <svg
          aria-hidden='true'
          width={iconSize}
          height={iconSize}
          viewBox='0 0 24 24'
          fill='none'
          stroke='var(--status-warning)'
          strokeWidth='2.2'
          strokeLinecap='round'
          strokeLinejoin='round'
        >
          <path d='M4 19V5l8 7 8-7v14' />
        </svg>
      )}
      {family === 'qwen' && (
        <svg
          aria-hidden='true'
          width={iconSize}
          height={iconSize}
          viewBox='0 0 24 24'
          fill='none'
          stroke='var(--brand-text)'
          strokeWidth='2.1'
          strokeLinecap='round'
        >
          <circle cx='11.5' cy='11.5' r='6.5' />
          <path d='m15 15 4.5 4.5' />
        </svg>
      )}
      {family === 'openrouter' && (
        <svg
          aria-hidden='true'
          width={iconSize}
          height={iconSize}
          viewBox='0 0 24 24'
          fill='none'
          stroke='var(--status-success)'
          strokeWidth='2.1'
          strokeLinecap='round'
          strokeLinejoin='round'
        >
          <circle cx='6' cy='12' r='2.5' />
          <circle cx='18' cy='7' r='2.5' />
          <circle cx='18' cy='17' r='2.5' />
          <path d='M8.5 11 15.5 8M8.5 13 15.5 16' />
        </svg>
      )}
      {family === 'groq' && (
        <svg
          aria-hidden='true'
          width={iconSize}
          height={iconSize}
          viewBox='0 0 24 24'
          fill='none'
          stroke='var(--status-danger)'
          strokeWidth='2.2'
          strokeLinecap='round'
          strokeLinejoin='round'
        >
          <path d='M13 2 4 14h7l-1 8 10-12h-7l0-8Z' />
        </svg>
      )}
      {family === 'ollama' && (
        <svg
          aria-hidden='true'
          width={iconSize}
          height={iconSize}
          viewBox='0 0 24 24'
          fill='none'
          stroke='var(--text-secondary)'
          strokeWidth='2'
          strokeLinecap='round'
          strokeLinejoin='round'
        >
          <rect x='4' y='5' width='16' height='14' rx='3' />
          <circle cx='9.5' cy='11.5' r='1.2' fill='var(--text-secondary)' />
          <circle cx='14.5' cy='11.5' r='1.2' fill='var(--text-secondary)' />
        </svg>
      )}
      {family === 'generic' && (
        <svg
          aria-hidden='true'
          width={iconSize}
          height={iconSize}
          viewBox='0 0 24 24'
          fill='none'
          stroke='var(--text-muted)'
          strokeWidth='2'
          strokeLinecap='round'
          strokeLinejoin='round'
        >
          <polygon points='12 3 20 7.5 20 16.5 12 21 4 16.5 4 7.5 12 3' />
        </svg>
      )}
    </span>
  )
}
