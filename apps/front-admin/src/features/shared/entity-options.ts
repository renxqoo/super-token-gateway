import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  catalogApi,
  financeApi,
  pluginsApi,
  upstreamApi,
  usersApi,
} from '@/api'
import { fetchAll, type OffsetPage, type PageQuery } from '@/api/pagination'
import { type PluginCapability } from '@/api/plugins'
import { priceVersionOptions, templateLabel } from './price-source'

type Option = { value: string; label: string }

function useEntityList<Row>(
  resource: string,
  scope: string,
  load: () => Promise<Row[]>,
  toOption: (row: Row) => Option
) {
  const query = useQuery({
    queryKey: [resource, 'options', scope],
    queryFn: load,
    staleTime: 60_000,
  })
  const options = useMemo(
    () => query.data?.map(toOption) ?? [],
    [query.data, toOption]
  )
  return { rows: query.data ?? [], options, loading: query.isPending }
}

function loadAll<Row>(
  fetchPage: (query: PageQuery) => Promise<OffsetPage<Row>>,
  maxItems?: number
) {
  return () => fetchAll(fetchPage, maxItems)
}

const loadAccounts = loadAll(financeApi.listBillingAccounts)
const loadChannels = loadAll(upstreamApi.listChannels, Infinity)
const loadUpstreams = loadAll(upstreamApi.listAccounts)
const loadModels = loadAll(catalogApi.listModels, Infinity)
const loadTemplates = loadAll(catalogApi.listPricingTemplates)
const loadRoutes = loadAll(catalogApi.listRoutes, Infinity)
const loadUsers = loadAll(usersApi.list)

type Rows<Load extends () => Promise<unknown[]>> = Awaited<
  ReturnType<Load>
>[number]

const accountOption = (row: Rows<typeof loadAccounts>) => ({
  value: row.id,
  label: `${row.name}（${row.currency}）`,
})
const namedOption = (row: { id: string; name: string }) => ({
  value: row.id,
  label: row.name,
})
const modelOption = (row: Rows<typeof loadModels>) => ({
  value: row.name,
  label: `${row.displayName}（${row.name}）`,
})
const templateOption = (row: Rows<typeof loadTemplates>) => ({
  value: row.id,
  label: templateLabel(row),
})
const routeOption = (row: Rows<typeof loadRoutes>) => ({
  value: row.id,
  label: `${row.modelName} → ${row.upstreamModel}`,
})
const userOption = (row: Rows<typeof loadUsers>) => ({
  value: row.id,
  label: `${row.display_name}（${row.email}）`,
})
const pluginOption = (row: { id: string; name: string; version: string }) => ({
  value: row.id,
  label: `${row.name}@${row.version}`,
})

export const useBillingAccounts = () =>
  useEntityList('billing-accounts', 'all', loadAccounts, accountOption)

export const useChannels = () =>
  useEntityList('channels', 'all', loadChannels, namedOption)

export function useUpstreamAccounts() {
  const { rows, loading } = useEntityList(
    'upstream-accounts',
    'all',
    loadUpstreams,
    namedOption
  )
  const options = useMemo(() => {
    const counts = new Map<string, number>()
    for (const { name } of rows) counts.set(name, (counts.get(name) ?? 0) + 1)
    return rows.map(({ name, id }) => ({
      value: id,
      label: (counts.get(name) ?? 0) > 1 ? `${name}（${id.slice(-8)}）` : name,
    }))
  }, [rows])
  return { options, rows, loading }
}

export const useModels = () =>
  useEntityList('models', 'all', loadModels, modelOption)

export const useRoutes = () =>
  useEntityList('routes', 'all', loadRoutes, routeOption)

export const useUsers = () =>
  useEntityList('users', 'all', loadUsers, userOption)

export function usePricingTemplates(side: 'CUSTOMER' | 'SUPPLIER') {
  const { rows, loading } = useEntityList(
    'pricing-templates',
    'all',
    loadTemplates,
    templateOption
  )
  return useMemo(() => {
    const templates = rows.filter((row) => row.side === side)
    return {
      loading,
      templates,
      options: templates.map(templateOption),
      priceOptions: priceVersionOptions(templates),
    }
  }, [rows, loading, side])
}

export function usePlugins(capability?: PluginCapability) {
  return useEntityList(
    'plugins',
    capability ?? 'all',
    async () => (await pluginsApi.list(capability)).items,
    pluginOption
  )
}

export function useBindableProviderPlugins() {
  const { rows, loading } = usePlugins('PROVIDER')
  return useMemo(
    () => ({
      loading,
      options: rows.filter((row) => row.enabled).map(pluginOption),
    }),
    [rows, loading]
  )
}
