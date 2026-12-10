import { useState } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { parityApi, pluginsApi } from '@/api'
import { Plus } from 'lucide-react'
import {
  type BuiltinPlugin,
  type Plugin,
  type PluginCapability,
} from '@/api/plugins'
import { type JsonObject } from '@/api/shared'
import { formatDateTime } from '@/lib/datetime'
import { requiredText } from '@/lib/validation'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import {
  ApiForm,
  SelectField,
  TextField,
  TextareaField,
} from '@/components/form'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { DataGrid, RowActions } from '@/components/resource-table'
import { operationOptions, optionLabel } from '@/features/shared/options'
import {
  InstallBuiltinDialog,
  PluginDialog,
  RevokePluginDialog,
} from './plugin-dialogs'
import { capabilityOptions, pluginKindOptions } from './plugin-options'

type PluginAction = {
  name: 'detail' | 'copy' | 'revoke' | 'test'
  plugin: Plugin
}

const pluginTestSchema = z.object({
  hook: z.enum([
    'on_request',
    'on_response',
    'on_stream_chunk',
    'on_stream_end',
  ]),
  model: requiredText('模型名称', 150),
  operation: z.string().min(1, '请选择操作类型'),
  text: z.string().max(65_536, '测试文本最多 65536 个字符'),
})

function PluginTestPanel({ plugin }: { plugin: Plugin }) {
  const [result, setResult] = useState<JsonObject | null>(null)
  return (
    <div className='space-y-4'>
      <ApiForm
        schema={pluginTestSchema}
        defaultValues={{
          hook: 'on_request',
          model: 'test-model',
          operation: 'chat',
          text: 'Contact me at alice@example.com or 13800138000',
        }}
        submitText='运行测试'
        successText='沙箱测试已完成'
        onSubmit={(values) => {
          setResult(null)
          return parityApi.testPlugin(plugin.id, values)
        }}
        onDone={({ data }) => setResult(data)}
      >
        {({ control }) => (
          <>
            <SelectField
              control={control}
              name='hook'
              label='Hook 阶段'
              options={[
                { value: 'on_request', label: '请求前（on_request）' },
                { value: 'on_response', label: '响应后（on_response）' },
                {
                  value: 'on_stream_chunk',
                  label: '流片段（on_stream_chunk）',
                },
                { value: 'on_stream_end', label: '流结束（on_stream_end）' },
              ]}
            />
            <SelectField
              control={control}
              name='operation'
              label='操作类型'
              options={operationOptions}
            />
            <div className='full'>
              <TextField control={control} name='model' label='模拟模型' />
            </div>
            <div className='full'>
              <TextareaField
                control={control}
                name='text'
                label='输入文本'
                rows={5}
              />
            </div>
          </>
        )}
      </ApiForm>
      {result && (
        <div className='space-y-2'>
          <h3 className='font-medium'>插件判定结果</h3>
          <JsonView value={result} />
        </div>
      )}
    </div>
  )
}

type CapabilityFilterProps = {
  value?: PluginCapability
  onChange: (value?: PluginCapability) => void
}

const capabilities: PluginCapability[] = ['CONTENT', 'PROVIDER', 'TOKENIZER']

function CapabilityFilter({ value, onChange }: CapabilityFilterProps) {
  return (
    <div className='flex flex-wrap gap-2' role='group' aria-label='插件能力'>
      <Button
        size='sm'
        variant={value ? 'outline' : 'secondary'}
        aria-pressed={!value}
        onClick={() => onChange(undefined)}
      >
        全部
      </Button>
      {capabilities.map((capability) => (
        <Button
          key={capability}
          size='sm'
          variant={value === capability ? 'secondary' : 'outline'}
          aria-pressed={value === capability}
          onClick={() => onChange(capability)}
        >
          {optionLabel(capabilityOptions, capability)}
        </Button>
      ))}
    </div>
  )
}

function PluginDetails({ plugin }: { plugin: Plugin }) {
  return (
    <>
      <DetailList
        items={[
          { label: '插件 ID', value: <CopyableText value={plugin.id} /> },
          { label: '摘要', value: <CopyableText value={plugin.digest} /> },
          {
            label: '签名密钥 ID',
            value: <CopyableText value={plugin.signing_key_id} />,
          },
          { label: '签名', value: <CopyableText value={plugin.signature} /> },
        ]}
      />
      {[
        { title: 'Manifest', value: plugin.manifest },
        { title: '供应商配置', value: plugin.provider_config },
        { title: 'Webhook 配置', value: plugin.webhook_config },
      ]
        .filter(({ value }) => value !== null)
        .map(({ title, value }) => (
          <div key={title} className='space-y-2'>
            <h3 className='font-medium'>{title}</h3>
            <JsonView value={value} />
          </div>
        ))}
    </>
  )
}

function InstalledPlugins({ capability }: { capability?: PluginCapability }) {
  const [action, setAction] = useState<PluginAction | null>(null)
  const close = () => setAction(null)
  const query = useQuery({
    queryKey: ['plugins', 'list', capability ?? 'all'],
    queryFn: () => pluginsApi.list(capability),
  })

  const columns: ColumnDef<Plugin>[] = [
    { accessorKey: 'name', header: '插件名称' },
    { accessorKey: 'version', header: '版本' },
    {
      accessorKey: 'capability',
      header: '能力',
      cell: ({ row }) =>
        optionLabel(capabilityOptions, row.original.capability),
    },
    {
      accessorKey: 'kind',
      header: '实现方式',
      cell: ({ row }) => optionLabel(pluginKindOptions, row.original.kind),
    },
    {
      accessorKey: 'enabled',
      header: '状态',
      cell: ({ row }) => (
        <StatusBadge domain='enabled' value={row.original.enabled} />
      ),
    },
    {
      accessorKey: 'builtin',
      header: '来源',
      cell: ({ row }) => (row.original.builtin ? '内置' : '自定义'),
    },
    {
      accessorKey: 'id',
      header: '插件 ID',
      cell: ({ row }) => <CopyableText value={row.original.id} />,
    },
    {
      accessorKey: 'created_at',
      header: '登记时间',
      cell: ({ row: { original } }) =>
        original.builtin ? '—' : formatDateTime(original.created_at),
    },
    {
      id: 'actions',
      cell: ({ row: { original: plugin } }) => (
        <RowActions
          actions={[
            {
              label: '查看详情',
              onSelect: () => setAction({ name: 'detail', plugin }),
            },
            ...(plugin.capability === 'CONTENT' && plugin.enabled
              ? [
                  {
                    label: '沙箱测试',
                    onSelect: () => setAction({ name: 'test', plugin }),
                  },
                ]
              : []),
            {
              label: '复制为新版本',
              onSelect: () => setAction({ name: 'copy', plugin }),
            },
            {
              label: '吊销',
              destructive: true,
              onSelect: () => setAction({ name: 'revoke', plugin }),
            },
          ]}
        />
      ),
    },
  ]

  return (
    <>
      <QueryContent query={query}>
        {({ items }) => (
          <DataGrid
            rows={items}
            columns={columns}
            getRowId={(plugin) => plugin.id}
            emptyText='暂无已登记的插件'
          />
        )}
      </QueryContent>
      <DetailSheet
        open={action?.name === 'detail'}
        title='插件详情'
        description={
          action ? `${action.plugin.name}@${action.plugin.version}` : undefined
        }
        onClose={close}
      >
        {action && <PluginDetails plugin={action.plugin} />}
      </DetailSheet>
      <DetailSheet
        open={action?.name === 'test'}
        title='插件沙箱测试'
        description={
          action ? `${action.plugin.name}@${action.plugin.version}` : undefined
        }
        onClose={close}
      >
        {action?.name === 'test' && <PluginTestPanel plugin={action.plugin} />}
      </DetailSheet>
      {action?.name === 'copy' && (
        <PluginDialog source={action.plugin} onClose={close} />
      )}
      {action?.name === 'revoke' && (
        <RevokePluginDialog plugin={action.plugin} onClose={close} />
      )}
    </>
  )
}

function BuiltinPlugins({ capability }: { capability?: PluginCapability }) {
  const [installing, setInstalling] = useState<BuiltinPlugin | null>(null)
  const query = useQuery({
    queryKey: ['builtin-plugins', capability ?? 'all'],
    queryFn: () => pluginsApi.listBuiltins(capability),
  })

  const columns: ColumnDef<BuiltinPlugin>[] = [
    { accessorKey: 'name', header: '插件名称' },
    { accessorKey: 'version', header: '版本' },
    {
      accessorKey: 'capability',
      header: '能力',
      cell: ({ row }) =>
        optionLabel(capabilityOptions, row.original.capability),
    },
    {
      accessorKey: 'description',
      header: '说明',
      cell: ({ row }) => (
        <span className='block max-w-96 whitespace-normal'>
          {row.original.description}
        </span>
      ),
    },
    {
      id: 'actions',
      cell: ({ row }) => (
        <Button
          size='sm'
          variant='outline'
          onClick={() => setInstalling(row.original)}
        >
          安装
        </Button>
      ),
    },
  ]

  return (
    <>
      <QueryContent query={query}>
        {({ items }) => (
          <DataGrid
            rows={items}
            columns={columns}
            getRowId={(plugin) => `${plugin.name}@${plugin.version}`}
            emptyText='暂无内置插件'
          />
        )}
      </QueryContent>
      {installing && (
        <InstallBuiltinDialog
          plugin={installing}
          onClose={() => setInstalling(null)}
        />
      )}
    </>
  )
}

export function PluginsPage() {
  const [source, setSource] = useState<'installed' | 'builtin'>('installed')
  const [capability, setCapability] = useState<PluginCapability>()
  const [creating, setCreating] = useState(false)
  return (
    <PageLayout
      title='插件中心'
      description='登记插件版本、安装内置插件或吊销版本。列表不包含吊销状态。'
      actions={
        <Button onClick={() => setCreating(true)}>
          <Plus /> 登记插件
        </Button>
      }
    >
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div
          className='inline-flex rounded-md border p-0.5'
          role='group'
          aria-label='插件来源'
        >
          {(
            [
              ['installed', '已登记'],
              ['builtin', '可安装内置'],
            ] as const
          ).map(([value, label]) => (
            <Button
              key={value}
              type='button'
              size='sm'
              variant={source === value ? 'secondary' : 'ghost'}
              aria-pressed={source === value}
              className='h-7 px-3 text-xs'
              onClick={() => setSource(value)}
            >
              {label}
            </Button>
          ))}
        </div>
        <CapabilityFilter value={capability} onChange={setCapability} />
      </div>
      {source === 'installed' ? (
        <InstalledPlugins capability={capability} />
      ) : (
        <BuiltinPlugins capability={capability} />
      )}
      {creating && <PluginDialog onClose={() => setCreating(false)} />}
    </PageLayout>
  )
}
