import { type ReactNode } from 'react'
import { Card, CardContent } from '@/components/ui/card'

type StatCardProps = { label: string; value: ReactNode; hint?: ReactNode }

export function StatCard({ label, value, hint }: StatCardProps) {
  return (
    <Card className='py-4'>
      <CardContent className='space-y-1 px-4'>
        <p className='text-sm text-muted-foreground'>{label}</p>
        <div className='text-xl font-semibold break-words'>{value}</div>
        {hint && <div className='text-xs text-muted-foreground'>{hint}</div>}
      </CardContent>
    </Card>
  )
}
