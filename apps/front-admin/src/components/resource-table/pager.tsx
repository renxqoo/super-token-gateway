import { ChevronLeft, ChevronRight } from 'lucide-react'
import { pageSizes } from '@/lib/list-search'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

type PagerProps = {
  page: number
  pageSize: number
  hasNext: boolean
  total?: number
  onChange: (patch: { page?: number; pageSize?: number }) => void
}

export function Pager({
  page,
  pageSize,
  hasNext,
  total,
  onChange,
}: PagerProps) {
  return (
    <div className='flex flex-wrap items-center justify-between gap-3 text-sm'>
      <div className='flex items-center gap-2 text-muted-foreground'>
        <Select
          value={String(pageSize)}
          onValueChange={(value) =>
            onChange({ pageSize: Number(value), page: undefined })
          }
        >
          <SelectTrigger size='sm' aria-label='每页条数'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {pageSizes.map((size) => (
              <SelectItem key={size} value={String(size)}>
                {size} 条/页
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {total !== undefined && <span>共 {total} 条</span>}
      </div>
      <div className='flex items-center gap-2'>
        <span className='text-muted-foreground'>第 {page} 页</span>
        <Button
          size='sm'
          variant='outline'
          disabled={page <= 1}
          onClick={() => onChange({ page: page > 2 ? page - 1 : undefined })}
        >
          <ChevronLeft /> 上一页
        </Button>
        <Button
          size='sm'
          variant='outline'
          disabled={!hasNext}
          onClick={() => onChange({ page: page + 1 })}
        >
          下一页 <ChevronRight />
        </Button>
      </div>
    </div>
  )
}
