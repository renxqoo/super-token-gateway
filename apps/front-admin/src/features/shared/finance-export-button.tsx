import { useState } from 'react'
import { financeApi } from '@/api'
import { Download, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { type FinanceExportType } from '@/api/finance'
import { downloadCsv } from '@/lib/csv'
import { Button } from '@/components/ui/button'

export function FinanceExportButton({
  type,
  filenamePrefix,
  filters,
  label = '导出全量 CSV',
  disabled = false,
}: {
  type: FinanceExportType
  filenamePrefix: string
  filters: Record<string, string | number | undefined>
  label?: string
  disabled?: boolean
}) {
  const [exporting, setExporting] = useState(false)

  async function handleClick() {
    setExporting(true)
    try {
      const csv = await financeApi.exportCsv(type, filters)
      downloadCsv(
        `${filenamePrefix}-${new Date().toISOString().slice(0, 10)}.csv`,
        csv
      )
      toast.success('CSV 已导出')
    } catch {
      toast.error('导出 CSV 失败，请稍后重试')
    } finally {
      setExporting(false)
    }
  }

  return (
    <Button
      size='sm'
      variant='outline'
      disabled={disabled || exporting}
      onClick={() => void handleClick()}
    >
      {exporting ? <Loader2 className='animate-spin' /> : <Download />}
      {label}
    </Button>
  )
}
