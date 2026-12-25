import { useNavigate, useRouter } from '@tanstack/react-router'
import { Button } from '@gateway/console-ui/ui/button'

export function NotFoundError() {
  const navigate = useNavigate()
  const { history } = useRouter()
  return (
    <div className='flex min-h-svh w-full items-center justify-center bg-[var(--bg-canvas)] px-4 py-12'>
      <div className='token-card flex w-full max-w-md flex-col items-center gap-3 p-8 text-center'>
        <span className='font-mono-tabular rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)] px-2.5 py-1 text-[13px] font-bold text-[var(--brand-on-soft)]'>
          404
        </span>
        <h1 className='text-[20px] font-bold tracking-tight text-[var(--text-primary)]'>
          页面不存在
        </h1>
        <p className='text-[13px] text-[var(--text-muted)]'>
          请检查路由地址或返回控制台。
        </p>
        <div className='mt-3 flex items-center gap-2.5'>
          <Button variant='outline' onClick={() => history.back()}>
            返回上一页
          </Button>
          <Button onClick={() => void navigate({ to: '/' })}>返回首页</Button>
        </div>
      </div>
    </div>
  )
}
