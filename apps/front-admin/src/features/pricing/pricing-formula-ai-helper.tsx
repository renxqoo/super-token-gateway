import { useMemo, useState } from 'react'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import { Label } from '@gateway/console-ui/ui/label'
import { Textarea } from '@gateway/console-ui/ui/textarea'
import { type PricingSide } from '@gateway/kernel'
import { Check, Copy, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { type PricingOperation } from '@/api/pricing'
import { buildFormulaAiPrompt } from './pricing-formula-prompt'

type Props = {
  operation: PricingOperation
  side: PricingSide
  currency: string
  symbol: string
  currentExpr: string
}

export function PricingFormulaAiHelper({
  operation,
  side,
  currency,
  symbol,
  currentExpr,
}: Props) {
  const [open, setOpen] = useState(false)
  const [requirement, setRequirement] = useState('')
  const [copied, setCopied] = useState(false)

  const promptText = useMemo(
    () =>
      buildFormulaAiPrompt({
        operation,
        side,
        currency,
        symbol,
        currentExpr,
        requirement,
      }),
    [operation, side, currency, symbol, currentExpr, requirement]
  )

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(promptText)
      setCopied(true)
      toast.success(
        '已复制完整 AI 提示词，可直接粘贴给 ChatGPT / Claude / DeepSeek'
      )
      setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error('剪贴板写入失败，请手动全选下方提示词复制')
    }
  }

  return (
    <>
      <Button
        type='button'
        size='sm'
        className='h-8 gap-1.5 px-3 text-[12px]'
        onClick={() => setOpen(true)}
      >
        <Sparkles className='size-3.5' /> AI 写公式助手
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className='flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[680px]'>
          <DialogHeader className='shrink-0 border-b border-[var(--border-subtle)] px-6 py-4'>
            <DialogTitle className='flex items-center gap-2 text-[16px]'>
              <Sparkles className='size-4 text-[var(--brand-primary)]' />
              AI 写公式提示词助手
            </DialogTitle>
            <DialogDescription>
              输入你的自然语言计费规则（或直接复制通用模板），粘贴给任意大模型即可生成符合本网关精确有理数
              DSL 规范的公式。
            </DialogDescription>
          </DialogHeader>

          <div className='flex-1 space-y-4 overflow-y-auto px-6 py-5'>
            <div className='grid gap-1.5'>
              <Label
                htmlFor='pv-ai-req'
                className='text-[12.5px] font-semibold'
              >
                粘贴官方定价表或描述你的计费需求（可选）
              </Label>
              <Textarea
                id='pv-ai-req'
                rows={3}
                className='text-[12.5px]'
                value={requirement}
                onChange={(e) => setRequirement(e.target.value)}
                placeholder='例如：128K 以内输入 ¥2/1M、输出 ¥8/1M；超过 128K 输入 ¥4/1M、输出 ¥16/1M；缓存命中统一 ¥0.5/1M'
              />
            </div>

            <div className='grid gap-1.5'>
              <Label
                htmlFor='pv-ai-prompt-preview'
                className='text-[12.5px] font-semibold'
              >
                将复制的完整 Prompt（含完整语法规范与当前币种/操作上下文）
              </Label>
              <Textarea
                id='pv-ai-prompt-preview'
                readOnly
                rows={12}
                className='font-mono-tabular rounded-xl border-[#1f2937] bg-[var(--bg-code)] text-[11.5px] leading-relaxed text-[#e5e7eb]'
                value={promptText}
              />
            </div>
          </div>

          <DialogFooter className='shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-6 py-3.5'>
            <Button
              type='button'
              variant='outline'
              onClick={() => setOpen(false)}
            >
              关闭
            </Button>
            <Button type='button' onClick={() => void handleCopy()}>
              {copied ? (
                <Check className='size-3.5' />
              ) : (
                <Copy className='size-3.5' />
              )}
              {copied ? '已复制提示词' : '一键复制 AI 提示词'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
