import { Badge } from '@/components/ui/badge'

type TagListProps = { values: string[] | null | undefined; emptyText?: string }

const visibleCount = 3

export function TagList({ values, emptyText = '—' }: TagListProps) {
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
