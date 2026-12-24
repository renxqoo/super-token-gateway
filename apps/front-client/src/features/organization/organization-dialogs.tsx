import { z } from 'zod'
import { orgsApi } from '@/api'
import {
  type CreateInvitationResponse,
  type EnterpriseOnboardingMode,
  type Organization,
  type OrgMember,
} from '@/api/orgs'
import { describeError } from '@/lib/api-error'
import { currencyCodeSchema, emailSchema, requiredText } from '@/lib/validation'
import {
  ConfirmAction,
  FormDialog,
  SelectField,
  TextField,
} from '@/components/form'
import { type Option } from '@/components/form/fields'
import { EnterpriseApplicationDialog } from '@/components/layout/enterprise-application-dialog'

const renameTeamSchema = z.object({
  name: requiredText('组织名称', 120),
})

const renamePersonalSchema = z.object({
  name: requiredText('账户名称', 120),
})

const switchCurrencySchema = z.object({
  settlement_currency: currencyCodeSchema,
})

const inviteSchema = z.object({
  email: emailSchema,
  role: z.enum(['OWNER', 'ADMIN', 'MEMBER']),
})

const acceptInviteSchema = z.object({
  token: z.string().trim().min(16, '请填写有效的邀请令牌').max(256),
})

type OrganizationDialogsProps = {
  orgId: string | null
  userId: string | undefined
  organization: Organization | undefined
  fallbackOrgName: string | undefined
  isTeamOrg: boolean
  isOrgOwner: boolean
  isCurrencyLocked: boolean
  canSelfOnboard: boolean
  hasExistingOrg: boolean
  onboardingMode: EnterpriseOnboardingMode
  currencyOptions: readonly Option[]
  creatingOrg: boolean
  leavingOrg: boolean
  renaming: boolean
  switchingCurrency: boolean
  inviting: boolean
  accepting: boolean
  removingMember: OrgMember | null
  onSelectOrg: (orgId: string) => void
  onCurrencyLockedMessage: (message: string | null) => void
  onInviteResult: (result: CreateInvitationResponse) => void
  onCloseCreatingOrg: () => void
  onCloseLeavingOrg: () => void
  onCloseRenaming: () => void
  onCloseSwitchingCurrency: () => void
  onCloseInviting: () => void
  onCloseAccepting: () => void
  onCloseRemovingMember: () => void
}

export function OrganizationDialogs({
  orgId,
  userId,
  organization,
  fallbackOrgName,
  isTeamOrg,
  isOrgOwner,
  isCurrencyLocked,
  canSelfOnboard,
  hasExistingOrg,
  onboardingMode,
  currencyOptions,
  creatingOrg,
  leavingOrg,
  renaming,
  switchingCurrency,
  inviting,
  accepting,
  removingMember,
  onSelectOrg,
  onCurrencyLockedMessage,
  onInviteResult,
  onCloseCreatingOrg,
  onCloseLeavingOrg,
  onCloseRenaming,
  onCloseSwitchingCurrency,
  onCloseInviting,
  onCloseAccepting,
  onCloseRemovingMember,
}: OrganizationDialogsProps) {
  return (
    <>
      {creatingOrg && canSelfOnboard && (
        <EnterpriseApplicationDialog
          mode={onboardingMode}
          isAdditional={hasExistingOrg}
          onCreated={(org) => onSelectOrg(org.id)}
          onClose={onCloseCreatingOrg}
        />
      )}

      {leavingOrg && orgId && userId && (
        <ConfirmAction
          title='退出组织'
          description={`确认退出组织「${organization?.name ?? fallbackOrgName ?? ''}」吗？你在该组织下创建的 API Key 与未消耗的组织子配额将被立即吊销，你的个人账户与余额不受任何影响。`}
          confirmText='确认退出'
          destructive
          successText='已退出组织'
          refresh={['client-orgs']}
          onConfirm={() => orgsApi.removeMember(orgId, userId)}
          onClose={onCloseLeavingOrg}
        />
      )}

      {renaming && orgId && organization && (
        <FormDialog
          title={isTeamOrg ? '重命名组织' : '重命名个人账户'}
          description={
            isTeamOrg
              ? '修改当前组织的显示名称。'
              : '修改当前个人账户的显示名称。'
          }
          schema={isTeamOrg ? renameTeamSchema : renamePersonalSchema}
          defaultValues={{ name: organization.name }}
          submitText='保存名称'
          successText={isTeamOrg ? '组织名称已更新' : '个人账户名称已更新'}
          refresh={['client-org', 'client-orgs']}
          onSubmit={({ name }) => orgsApi.updateOrg(orgId, { name })}
          onClose={onCloseRenaming}
        >
          {({ control }) => (
            <div className='full'>
              <TextField
                control={control}
                name='name'
                label={isTeamOrg ? '组织名称' : '账户名称'}
              />
            </div>
          )}
        </FormDialog>
      )}

      {switchingCurrency && orgId && organization && (
        <FormDialog
          title='切换结算币种'
          description='仅在当前账户尚未产生充值、消费、赠金或订阅流水（零流水）时支持切换结算币种；产生首笔账务活动后将永久锁定。'
          schema={switchCurrencySchema}
          defaultValues={{
            settlement_currency: organization.settlement_currency,
          }}
          submitText='确认切换'
          successText='结算币种已更新'
          refresh={[
            'client-org',
            'client-orgs',
            'client-wallet',
            'client-models',
            'client-plans',
          ]}
          onSubmit={async ({ settlement_currency }) => {
            try {
              const result = await orgsApi.updateOrg(orgId, {
                settlement_currency,
              })
              onCurrencyLockedMessage(null)
              return result
            } catch (err) {
              const info = describeError(err)
              if (info.code === 'currency_locked' || info.status === 409) {
                onCurrencyLockedMessage(info.message)
              }
              throw err
            }
          }}
          onClose={onCloseSwitchingCurrency}
        >
          {({ control }) => (
            <div className='full'>
              <SelectField
                control={control}
                name='settlement_currency'
                label='目标结算币种'
                description='切换后钱包与账单将立即按新币种结算。'
                disabled={isCurrencyLocked}
                options={currencyOptions}
              />
            </div>
          )}
        </FormDialog>
      )}

      {inviting && orgId && (
        <FormDialog
          title='邀请成员加入组织'
          description='生成邀请令牌并自动入队邮件通知，受邀者需使用匹配邮箱登录并接受邀请。'
          schema={inviteSchema}
          defaultValues={{ email: '', role: 'MEMBER' }}
          submitText='生成邀请'
          successText='邀请已创建'
          refresh={['client-org-invites']}
          onSubmit={(values) => orgsApi.createInvitation(orgId, values)}
          onDone={({ data }) => onInviteResult(data)}
          onClose={onCloseInviting}
        >
          {({ control }) => (
            <>
              <div className='full'>
                <TextField
                  control={control}
                  name='email'
                  label='受邀邮箱'
                  type='email'
                />
              </div>
              <div className='full'>
                <SelectField
                  control={control}
                  name='role'
                  label='成员角色'
                  options={
                    isOrgOwner
                      ? [
                          { value: 'MEMBER', label: '成员（MEMBER）' },
                          { value: 'ADMIN', label: '管理员（ADMIN）' },
                          { value: 'OWNER', label: '所有者（OWNER）' },
                        ]
                      : [
                          { value: 'MEMBER', label: '成员（MEMBER）' },
                          { value: 'ADMIN', label: '管理员（ADMIN）' },
                        ]
                  }
                />
              </div>
            </>
          )}
        </FormDialog>
      )}

      {accepting && (
        <FormDialog
          title='接受组织邀请'
          description='粘贴收到的邀请令牌即可加入对应组织。'
          schema={acceptInviteSchema}
          defaultValues={{ token: '' }}
          submitText='接受邀请'
          successText='已成功加入组织'
          refresh={['client-orgs']}
          onSubmit={({ token }) => orgsApi.acceptInvitation(token)}
          onDone={({ data }) => onSelectOrg(data.organization_id)}
          onClose={onCloseAccepting}
        >
          {({ control }) => (
            <div className='full'>
              <TextField
                control={control}
                name='token'
                label='邀请令牌'
                placeholder='粘贴邀请令牌…'
              />
            </div>
          )}
        </FormDialog>
      )}

      {removingMember && orgId && (
        <ConfirmAction
          title={
            removingMember.user_id === userId ? '退出组织' : '移除组织成员'
          }
          description={`确认将 ${removingMember.name || removingMember.email || removingMember.user_id} 移出当前组织吗？该成员绑定的 API Key 与未消耗子配额将被立即吊销。`}
          confirmText='确认移除'
          destructive
          successText='成员已移除'
          refresh={[
            'client-org-members',
            'client-orgs',
            'client-org-allocations',
            'client-org-member-usage',
          ]}
          onConfirm={() => orgsApi.removeMember(orgId, removingMember.user_id)}
          onClose={onCloseRemovingMember}
        />
      )}
    </>
  )
}
