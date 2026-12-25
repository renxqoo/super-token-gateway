import { Link } from '@tanstack/react-router'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Textarea } from '@gateway/console-ui/ui/textarea'
import { KeyRound, Play, Square } from 'lucide-react'

export function PlaygroundMissingKeyAlert({
  scopeLabel,
}: {
  scopeLabel: string
}) {
  return (
    <Alert>
      <KeyRound className='size-4' />
      <AlertTitle>当前{scopeLabel}尚未创建可用 API Key</AlertTitle>
      <AlertDescription className='flex flex-wrap items-center justify-between gap-2'>
        <span>
          Playground 代理要求提供归属当前{scopeLabel}的启用中 API
          Key（sk_live_...）。
        </span>
        <Button size='sm' variant='outline' asChild>
          <Link to='/keys'>前往创建 API Key</Link>
        </Button>
      </AlertDescription>
    </Alert>
  )
}

export function PlaygroundPromptCard({
  userPrompt,
  running,
  onUserPromptChange,
  onRun,
  onStop,
}: {
  userPrompt: string
  running: boolean
  onUserPromptChange: (value: string) => void
  onRun: () => void
  onStop: () => void
}) {
  return (
    <SectionCard title='提示词输入'>
      <div className='space-y-3'>
        <Textarea
          aria-label='用户输入'
          rows={4}
          value={userPrompt}
          onChange={(event) => onUserPromptChange(event.target.value)}
          placeholder='输入你的测试消息或生成提示词…'
        />
        <div className='flex gap-2'>
          <Button disabled={running} onClick={onRun}>
            <Play /> {running ? '生成中…' : '发送请求'}
          </Button>
          {running && (
            <Button variant='outline' onClick={onStop}>
              <Square /> 停止
            </Button>
          )}
        </div>
      </div>
    </SectionCard>
  )
}
