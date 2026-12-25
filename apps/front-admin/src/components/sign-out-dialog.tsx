import { useMutation } from '@tanstack/react-query'
import { authApi } from '@/api'
import { ConfirmDialog } from '@gateway/console-ui/chrome/confirm-dialog'
import { toast } from 'sonner'
import { useAuthStore } from '@/stores/auth-store'

interface SignOutDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function SignOutDialog({ open, onOpenChange }: SignOutDialogProps) {
  const clear = useAuthStore((state) => state.clear)
  const mutation = useMutation({
    mutationFn: authApi.logout,
    onError: () => {
      if (useAuthStore.getState().session)
        toast.warning('已退出此标签页，但未能确认服务端会话已注销')
    },
    onSettled: clear,
  })

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title='退出登录'
      desc='确定退出当前管理员账号吗？'
      cancelBtnText='取消'
      confirmText='退出登录'
      destructive
      isLoading={mutation.isPending}
      handleConfirm={() => mutation.mutate()}
      className='sm:max-w-sm'
    />
  )
}
