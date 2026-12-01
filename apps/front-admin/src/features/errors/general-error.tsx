import { useNavigate } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'

export function GeneralError() {
  const navigate = useNavigate()
  return (
    <div className='flex h-svh w-full flex-col items-center justify-center gap-2 px-4'>
      <h1 className='text-2xl font-bold'>页面出错了</h1>
      <p className='text-center text-muted-foreground'>
        请重新加载页面。如果刚提交过操作，请先查询结果，不要重复提交。
      </p>
      <div className='mt-6 flex gap-4'>
        <Button variant='outline' onClick={() => window.location.reload()}>
          重新加载
        </Button>
        <Button onClick={() => void navigate({ to: '/' })}>返回首页</Button>
      </div>
    </div>
  )
}
