import { type InvitationMailDelivery } from '@/api/orgs'

export function invitationDeliveryText(
  mailDelivery?: InvitationMailDelivery
): string {
  return mailDelivery === 'smtp_not_configured'
    ? '当前环境未配置 SMTP，请复制下方邀请链接发送给成员'
    : '邮件已入队等待投递'
}

export function resolveInviteUrl(
  inviteUrl: string | undefined,
  token: string
): string {
  return (
    inviteUrl ||
    `${window.location.origin}/join?token=${encodeURIComponent(token)}`
  )
}
