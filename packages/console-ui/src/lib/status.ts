export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

export type StatusMeta = {
  label: string
  tone: Tone
}

export type StatusCatalogMap = Readonly<
  Record<string, Readonly<Record<string, StatusMeta>>>
>

export const STATUS_TONE_CLASSES: Readonly<Record<Tone, string>> = {
  success:
    'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]',
  warning:
    'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]',
  danger:
    'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]',
  info: 'border-[var(--status-info-border)] bg-[var(--status-info-bg)] text-[var(--status-info)]',
  neutral:
    'border-[var(--border-subtle)] bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]',
}

export const STATUS_DOT_CLASSES: Readonly<Record<Tone, string>> = {
  success: 'bg-[var(--status-success)]',
  warning: 'bg-[var(--status-warning)]',
  danger: 'bg-[var(--status-danger)]',
  info: 'bg-[var(--status-info)]',
  neutral: 'bg-[var(--text-muted)]',
}

export function createStatusLookup<T extends StatusCatalogMap>(statuses: T) {
  function statusMeta(domain: keyof T, value: string): StatusMeta {
    const entries = statuses[domain]
    if (entries && Object.hasOwn(entries, value)) {
      return entries[value]!
    }
    return { label: value, tone: 'neutral' }
  }

  function statusLabel(domain: keyof T, value: string): string {
    return statusMeta(domain, value).label
  }

  return { statuses, statusMeta, statusLabel }
}
