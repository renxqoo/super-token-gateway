import { Badge } from '../ui/badge'

export type TagListProps = {
  values: string[] | null | undefined
  emptyText?: string
  visibleCount?: number
}

export function TagList({
  values,
  emptyText = '—',
  visibleCount = 3,
}: TagListProps) {
  if (!values?.length)
    return <span className='text-muted-foreground'>{emptyText}</span>
  return (
    <div className='flex flex-wrap gap-1' title={values.join('、')}>
      {values.slice(0, visibleCount).map((value) => (
        <Badge key={value} variant='secondary'>
          {value}
        </Badge>
      ))}
      {values.length > visibleCount && (
        <Badge variant='outline'>+{values.length - visibleCount}</Badge>
      )}
    </div>
  )
}
