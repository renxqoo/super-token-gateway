import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { type ColumnDef } from '@tanstack/react-table'
import { pluginsApi } from '@/api'
import { Plus } from 'lucide-react'
import {
  type BuiltinPlugin,
  type Plugin,
  type PluginCapability,
} from '@/api/plugins'
import { formatDateTime } from '@/lib/datetime'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { DataGrid, RowActions } from '@/components/resource-table'
import { optionLabel } from '@/features/shared/options'
import {
  InstallBuiltinDialog,
  PluginDialog,
  RevokePluginDialog,
} from './plugin-dialogs'
import { capabilityOptions, pluginKindOptions } from './plugin-options'

type PluginAction = { name: 'detail' | 'copy' | 'revoke'; plugin: Plugin }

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
      <CapabilityFilter value={capability} onChange={setCapability} />
      <Tabs defaultValue='installed' className='gap-4'>
        <TabsList>
          <TabsTrigger value='installed'>已登记</TabsTrigger>
          <TabsTrigger value='builtin'>内置插件</TabsTrigger>
        </TabsList>
        <TabsContent value='installed'>
          <InstalledPlugins capability={capability} />
        </TabsContent>
        <TabsContent value='builtin'>
          <BuiltinPlugins capability={capability} />
        </TabsContent>
      </Tabs>
      {creating && <PluginDialog onClose={() => setCreating(false)} />}
    </PageLayout>
  )
}
