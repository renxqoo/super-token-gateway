import { type PlaygroundUsage } from '@gateway/ai/playground'
import { Badge } from '@gateway/console-ui/ui/badge'
import { formatPlaygroundUsageBadge } from './playground-usage'

export function TurnMetricsBadges({
  ttftMs,
  latencyMs,
  routedModel,
  usage,
  cost,
  costEstimated,
  requestId,
}: {
  ttftMs?: number
  latencyMs?: number
  routedModel?: string
  usage?: PlaygroundUsage
  cost?: string
  costEstimated?: boolean
  requestId?: string
}) {
  return (
    <div className='flex flex-wrap gap-1.5'>
      {ttftMs !== undefined && (
        <Badge variant='outline'>TTFT {ttftMs} ms</Badge>
      )}
      {latencyMs !== undefined && (
        <Badge variant='outline'>总耗时 {latencyMs} ms</Badge>
      )}
      {routedModel && (
        <Badge variant='secondary' className='max-w-full whitespace-normal'>
          {routedModel}
        </Badge>
      )}
      {usage && (
        <Badge variant='outline' className='font-mono'>
          {formatPlaygroundUsageBadge(usage)}
        </Badge>
      )}
      {cost && (
        <Badge variant='outline' className='font-mono'>
          {costEstimated ? `预估费用 ${cost}` : `费用 ${cost}`}
        </Badge>
      )}
      {requestId && (
        <Badge variant='outline' className='font-mono'>
          {requestId.slice(0, 10)}
        </Badge>
      )}
    </div>
  )
}
