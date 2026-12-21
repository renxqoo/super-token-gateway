import { useState } from 'react'
import { LogOut } from 'lucide-react'
import { useAuthStore } from '@/stores/auth-store'
import { formatDateTime } from '@/lib/datetime'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { SectionCard } from '@/components/page/section-card'
import { SignOutDialog } from '@/components/sign-out-dialog'

export function AccountPage() {
  const session = useAuthStore((state) => state.session)
  const [signingOut, setSigningOut] = useState(false)

  if (!session) return null

  return (
    <PageLayout
      title='管理员会话与账号'
      description='当前后台采用 HttpOnly Host-Only Cookie 会话认证，不向浏览器本地存储写入任何令牌。'
      actions={
        <Button variant='destructive' onClick={() => setSigningOut(true)}>
          <LogOut className='size-4' /> 退出登录
        </Button>
      }
    >
      <SectionCard title='当前登录信息'>
        <DetailList
          items={[
            { label: '名称', value: session.user.name },
            { label: '邮箱', value: session.user.email },
            {
              label: '角色',
              value: (
                <StatusBadge domain='userRole' value={session.user.role} />
              ),
            },
            {
              label: '用户 ID',
              value: <CopyableText value={session.user.id} />,
            },
            {
              label: '会话 ID',
              value: <CopyableText value={session.session.id} />,
            },
            {
              label: '会话签发时间',
              value: formatDateTime(session.session.created_at, true),
            },
            {
              label: '会话过期时间',
              value: formatDateTime(session.session.expires_at, true),
            },
          ]}
        />
      </SectionCard>
      <SignOutDialog open={signingOut} onOpenChange={setSigningOut} />
    </PageLayout>
  )
}
