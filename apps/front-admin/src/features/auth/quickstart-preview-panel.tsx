import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { cn } from '@gateway/console-ui/lib/utils'
import { Button } from '@gateway/console-ui/ui/button'
import { CheckCircle2, Copy, KeyRound, Terminal } from 'lucide-react'
import { type QuickstartBootstrapResult } from '@/api/quickstart'

type QuickstartPreviewPanelProps = {
  result: QuickstartBootstrapResult | null
  previewModelId: string
  previewCurl: string
  onCopyCurl: (snippet: string) => void
  onReset: () => void
  onEnterAdmin: () => void
}

export function QuickstartPreviewPanel({
  result,
  previewModelId,
  previewCurl,
  onCopyCurl,
  onReset,
  onEnterAdmin,
}: QuickstartPreviewPanelProps) {
  return (
    <aside
      className={cn(
        'token-card col-span-12 flex flex-col gap-5 p-6 lg:col-span-5',
        result && 'border-[var(--status-success-border)]'
      )}
    >
      <div className='flex items-start gap-3'>
        <span
          className={cn(
            'flex size-8 shrink-0 items-center justify-center rounded-full',
            result
              ? 'bg-[var(--status-success-bg)] text-[var(--status-success)]'
              : 'bg-[var(--brand-soft)] text-[var(--brand-primary)]'
          )}
        >
          {result ? (
            <CheckCircle2 className='size-4' />
          ) : (
            <Terminal className='size-4' />
          )}
        </span>
        <div className='min-w-0'>
          <h3 className='text-[15px] font-semibold text-[var(--text-primary)]'>
            {result ? '网关已就绪，立即开始调用' : '部署后就绪预览'}
          </h3>
          <p className='mt-0.5 text-[12px] text-[var(--text-muted)]'>
            {result
              ? `渠道「${result.channel.name}」、模型「${previewModelId}」与路由已原子创建并生效。`
              : '完成左侧部署后将立即签发首个可用 API Key 并生成连通性测试命令。'}
          </p>
        </div>
      </div>

      {result?.demo_api_key ? (
        <div className='flex flex-col gap-2.5 rounded-xl border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] p-4'>
          <div className='flex items-center justify-between text-[12px] font-semibold text-[var(--status-warning)]'>
            <span className='flex items-center gap-1.5'>
              <KeyRound className='size-3.5' />
              您的 Gateway API Key · 仅展示一次
            </span>
            <span className='font-mono-tabular'>SHA-256 托管</span>
          </div>
          <div className='flex items-center justify-between gap-2 rounded-lg border border-[var(--status-warning-border)] bg-[var(--bg-surface)] px-3 py-2'>
            <CopyableText
              value={result.demo_api_key.secret_key}
              className='max-w-full font-semibold text-[var(--text-primary)]'
            />
          </div>
          <p className='text-[11.5px] leading-normal text-[var(--status-warning)]'>
            密钥前缀：{result.demo_api_key.key_prefix} · 所属组织 ID：
            <span className='font-mono-tabular'>{result.organization_id}</span>
          </p>
        </div>
      ) : (
        <div className='rounded-xl border border-[var(--status-warning-border)]/70 bg-[var(--status-warning-bg)]/70 p-4 text-[12px] text-[var(--status-warning)]'>
          <div className='flex items-center justify-between font-semibold'>
            <span className='flex items-center gap-1.5'>
              <KeyRound className='size-3.5' />
              一次性明文密钥保护
            </span>
            <span className='font-mono-tabular text-[11px]'>SHA-256 托管</span>
          </div>
          <p className='mt-1.5 leading-relaxed opacity-90'>
            提交后若开启自动签发，此处将一次性展示{' '}
            <code className='font-mono-tabular rounded border border-[var(--status-warning-border)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--text-primary)]'>
              sk_live_…
            </code>{' '}
            测试密钥；服务端仅存储哈希，关闭页面后不可再次查看。
          </p>
        </div>
      )}

      <div className='flex flex-col gap-2.5 rounded-xl border border-[#1f2937] bg-[var(--bg-code)] p-4 text-[#f9fafb]'>
        <div className='flex items-center justify-between'>
          <span className='font-mono-tabular text-[11.5px] text-gray-300'>
            cURL · 快速验证连通性
          </span>
          <button
            type='button'
            onClick={() => onCopyCurl(previewCurl)}
            className='inline-flex items-center gap-1 rounded-md bg-white/10 px-2.5 py-1 text-[11.5px] font-medium text-white transition-colors hover:bg-white/20'
          >
            <Copy className='size-3' />
            <span>复制 cURL</span>
          </button>
        </div>
        <pre className='font-mono-tabular m-0 overflow-x-auto text-[11.5px] leading-[19px] whitespace-pre text-gray-200'>
          {previewCurl}
        </pre>
      </div>

      {result && (
        <div className='grid grid-cols-2 gap-3 pt-1'>
          <Button type='button' variant='outline' onClick={onReset}>
            继续添加渠道
          </Button>
          <Button type='button' onClick={onEnterAdmin}>
            进入管理后台
          </Button>
        </div>
      )}
    </aside>
  )
}
