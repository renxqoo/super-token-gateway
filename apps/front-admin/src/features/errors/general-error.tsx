import { useNavigate } from '@tanstack/react-router'
import { Button } from '@gateway/console-ui/ui/button'

export function GeneralError() {
  const navigate = useNavigate()
  return (
    <div className='flex min-h-svh w-full items-center justify-center bg-[var(--bg-canvas)] px-4 py-12'>
      <div className='flex w-full max-w-md flex-col items-center gap-3 rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] p-8 text-center shadow-[var(--shadow-card)]'>
        <span className='font-mono-tabular rounded-lg border border-[var(--status-danger-border)] bg-[var(--bg-surface)] px-2.5 py-1 text-[13px] font-bold text-[var(--status-danger)]'>
          500
        </span>
        <h1 className='text-[20px] font-bold tracking-tight text-[var(--status-danger)]'>
          页面出错了
        </h1>
        <p className='text-[13px] font-medium text-[var(--status-danger)]'>
          请先查询结果，不要重复提交。
        </p>
        <div className='mt-3 flex items-center gap-2.5'>
          <Button
            variant='outline'
            className='border-[var(--status-danger-border)] bg-[var(--bg-surface)] text-[var(--status-danger)] hover:bg-[var(--bg-surface)]/80'
            onClick={() => window.location.reload()}
          >
            重新加载
          </Button>
          <Button variant='outline' onClick={() => void navigate({ to: '/' })}>
            返回首页
          </Button>
        </div>
      </div>
    </div>
  )
}
