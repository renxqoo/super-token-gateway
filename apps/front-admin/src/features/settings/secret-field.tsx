import { useState } from 'react'
import { Eye, EyeOff, RotateCcw, Trash2 } from 'lucide-react'
import type { SecretMaskView } from '@/api/system-settings'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export type SecretDraftValue = string | null | undefined

type SecretFieldProps = {
  id: string
  label: string
  placeholder?: string
  hint?: string
  mask?: SecretMaskView
  value: SecretDraftValue
  onChange: (next: SecretDraftValue) => void
  disabled?: boolean
}

export function SecretField({
  id,
  label,
  placeholder,
  hint,
  mask,
  value,
  onChange,
  disabled,
}: SecretFieldProps) {
  const [revealed, setRevealed] = useState(false)
  const isClearing = value === null
  const isReplacing = typeof value === 'string' && value.length > 0
  const configured = Boolean(mask?.configured)

  return (
    <div className='space-y-1.5'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <Label htmlFor={id}>{label}</Label>
        <div className='flex items-center gap-1.5'>
          {isClearing ? (
            <Badge variant='destructive' className='text-[11px]'>
              保存后将清空
            </Badge>
          ) : isReplacing ? (
            <Badge variant='default' className='text-[11px]'>
              待更新
            </Badge>
          ) : configured ? (
            <Badge variant='secondary' className='font-mono text-[11px]'>
              已配置 {mask?.masked}
            </Badge>
          ) : (
            <Badge variant='outline' className='text-[11px]'>
              未配置
            </Badge>
          )}
        </div>
      </div>

      <div className='flex items-center gap-1.5'>
        <div className='relative flex-1'>
          <Input
            id={id}
            type={revealed ? 'text' : 'password'}
            autoComplete='new-password'
            disabled={disabled || isClearing}
            value={typeof value === 'string' ? value : ''}
            onChange={(e) => {
              const next = e.target.value
              onChange(next.length > 0 ? next : undefined)
            }}
            placeholder={
              isClearing
                ? '已标记清空，点击撤销可恢复保留原密钥'
                : configured
                  ? '留空则保留现有加密密钥，输入新值可覆盖'
                  : (placeholder ?? '请输入密钥')
            }
            className='pr-9 font-mono text-xs'
          />
          <Button
            type='button'
            size='icon'
            variant='ghost'
            disabled={disabled || isClearing}
            aria-label={revealed ? '隐藏密钥' : '显示输入'}
            className='absolute top-1/2 right-1 size-7 -translate-y-1/2'
            onClick={() => setRevealed((prev) => !prev)}
          >
            {revealed ? (
              <EyeOff className='size-3.5' />
            ) : (
              <Eye className='size-3.5' />
            )}
          </Button>
        </div>
        {configured && !isClearing && (
          <Button
            type='button'
            size='sm'
            variant='outline'
            disabled={disabled}
            onClick={() => onChange(null)}
            title='清空已存储密钥'
          >
            <Trash2 className='size-3.5' />
          </Button>
        )}
        {(isClearing || isReplacing) && (
          <Button
            type='button'
            size='sm'
            variant='outline'
            disabled={disabled}
            onClick={() => onChange(undefined)}
            title='还原为保留现有密钥'
          >
            <RotateCcw className='size-3.5' />
          </Button>
        )}
      </div>

      {hint && <p className='text-xs text-muted-foreground'>{hint}</p>}
    </div>
  )
}
