import { useNavigate, useRouter } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'

export function NotFoundError() {
  const navigate = useNavigate()
  const { history } = useRouter()
  return (
    <div className='flex h-svh w-full flex-col items-center justify-center gap-2 px-4'>
      <h1 className='text-2xl font-bold'>页面不存在</h1>
      <p className='text-center text-muted-foreground'>
        地址可能有误，或页面已移除。
      </p>
      <div className='mt-6 flex gap-4'>
        <Button variant='outline' onClick={() => history.back()}>
          返回上一页
        </Button>
        <Button onClick={() => void navigate({ to: '/' })}>返回首页</Button>
      </div>
    </div>
  )
}
