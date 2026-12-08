import { useCallback, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { releasesApi } from '@/api'
import { type OnboardingRelease } from '@/api/releases'
import { describeError } from '@/lib/api-error'
import { Button } from '@/components/ui/button'
import { ApiForm, ComboboxField, ConfirmAction } from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { ModelFields } from '@/features/models/model-fields'
import { usePricingTemplates } from '@/features/shared/entity-options'
import { ReleaseHistoryCard } from '@/features/shared/release-history-card'
import { DeploymentsField } from './deployments-field'
import {
  onboardingDefaults,
  onboardingSchema,
  toOnboardingRelease,
} from './onboarding-form'
import { OnboardingPreview } from './onboarding-preview'
import { ReleaseLookup } from './release-lookup'
import { releasePollInterval } from './release-progress'
import { ReleaseSummary } from './release-summary'
import { submitRelease } from './submit-release'

function OnboardingStatus({ model, id }: { model: string; id: string }) {
  const query = useQuery({
    queryKey: ['onboarding', model, id],
    queryFn: () => releasesApi.getOnboarding(model, id),
    refetchInterval: ({ state }) =>
      describeError(state.error).code === 'not_found'
        ? false
        : releasePollInterval(state.data?.data, state.dataUpdateCount),
  })
  if (query.isError && describeError(query.error).code === 'not_found')
    return <p role='status'>未找到该模型的发布记录，请核对模型和发布 ID。</p>
  return (
    <QueryContent query={query}>
      {({ data }) => (
        <div className='space-y-3'>
          <ReleaseSummary
            release={data}
            status={
              data.state === 'PENDING'
                ? 'PENDING'
                : (data.current_configuration ?? data.state)
            }
          />
          <Button
            size='sm'
            variant='outline'
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            刷新状态
          </Button>
        </div>
      )}
    </QueryContent>
  )
}

export function ModelOnboardingPage() {
  const rawSearch = useSearch({ strict: false }) as {
    model?: string
    release?: string
  }
  const search = {
    model: typeof rawSearch.model === 'string' ? rawSearch.model : undefined,
    release:
      typeof rawSearch.release === 'string' ? rawSearch.release : undefined,
  }
  const navigate = useNavigate()
  const prices = usePricingTemplates('CUSTOMER')
  const [defaults] = useState(onboardingDefaults)
  const [draft, setDraft] = useState<OnboardingRelease | null>(null)
  const [publishing, setPublishing] = useState(false)
  const clearDraft = useCallback(() => setDraft(null), [])
  const track = (model: string, release: string) =>
    void navigate({
      to: '.',
      search: { model, release } as never,
    })

  return (
    <PageLayout
      title='模型一站式接入向导'
      description='一次性创建模型和上游部署。发布前需要先校验，也可以试算费用。'
      actions={
        <Button variant='outline' asChild>
          <Link to='/models'>返回模型与路由</Link>
        </Button>
      }
    >
      <SectionCard title='1. 填写并校验配置'>
        <ApiForm
          schema={onboardingSchema}
          defaultValues={defaults}
          submitText='校验配置'
          successText='配置校验通过'
          onEdit={clearDraft}
          onSubmit={async (values) => {
            setDraft(null)
            const { config_epoch } = await releasesApi.getEpoch()
            const release = toOnboardingRelease(values, config_epoch)
            const { pending } = await releasesApi.validateOnboarding(release)
            return { pending, data: release }
          }}
          onDone={({ data }) => setDraft(data)}
        >
          {({ control }) => (
            <>
              <ModelFields control={control} />
              <div className='full'>
                <ComboboxField
                  control={control}
                  name='billing_price_id'
                  label='客户价格版本'
                  options={prices.priceOptions}
                  loading={prices.loading}
                />
              </div>
              <DeploymentsField control={control} />
            </>
          )}
        </ApiForm>
      </SectionCard>
      {draft && (
        <SectionCard
          title='2. 试算并发布'
          description={`已按配置版本 ${draft.expected_epoch} 校验。修改上方配置后需要重新校验。`}
          actions={
            <Button onClick={() => setPublishing(true)}>发布模型</Button>
          }
        >
          <OnboardingPreview key={draft.id} release={draft} />
        </SectionCard>
      )}
      <ReleaseHistoryCard
        kind='MODEL'
        modelName={search.model}
        title='模型接入发布历史'
        description='展示近期模型一站式接入发布记录，点击“查看状态”即可定位节点生效结果。'
        onInspect={(item) => {
          if (item.model_name) track(item.model_name, item.id)
        }}
      />
      <SectionCard
        title='发布状态'
        description='使用模型与发布 ID 查询结果。已受理的发布会自动刷新约 5 分钟。'
      >
        <ReleaseLookup
          model={search.model}
          release={search.release}
          onLookup={track}
        />
        {search.model && search.release && (
          <OnboardingStatus
            key={`${search.model}:${search.release}`}
            model={search.model}
            id={search.release}
          />
        )}
      </SectionCard>
      {publishing && draft && (
        <ConfirmAction
          title='发布模型'
          description={`将发布 ${draft.model.name} 和 ${draft.deployments.length} 个上游部署，生效后即可接收请求。`}
          confirmText='确认发布'
          successText='模型已发布'
          pendingText='发布已受理，正在生效'
          refresh={['models', 'routes', 'onboarding']}
          onConfirm={() =>
            submitRelease(
              () => releasesApi.publishOnboarding(draft),
              () => track(draft.model.name, draft.id)
            )
          }
          onClose={() => setPublishing(false)}
        />
      )}
    </PageLayout>
  )
}
