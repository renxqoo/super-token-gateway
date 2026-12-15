import type { ReactNode } from 'react'
import {
  CheckCircle2,
  FlaskConical,
  Loader2,
  Save,
  XCircle,
} from 'lucide-react'
import type {
  AdminSystemSetting,
  TestSystemSettingResult,
} from '@/api/system-settings'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { CopyableText } from '@/components/display/copyable-text'

type IntegrationCardProps = {
  setting: AdminSystemSetting
  enabled: boolean
  onEnabledChange?: (next: boolean) => void
  showMasterSwitch?: boolean
  endpointLabel?: string
  endpointPath?: string
  saving: boolean
  testing?: boolean
  onSave: () => void
  onTest?: () => void
  testResult?: TestSystemSettingResult | null
  errorMessage?: string | null
  children: ReactNode
}

const sourceLabel: Record<AdminSystemSetting['source'], string> = {
  db: '数据库配置',
  env_fallback: '环境变量回退',
  default: '默认配置',
}

export function IntegrationCard({
  setting,
  enabled,
  onEnabledChange,
  showMasterSwitch = true,
  endpointLabel,
  endpointPath,
  saving,
  testing = false,
  onSave,
  onTest,
  testResult,
  errorMessage,
  children,
}: IntegrationCardProps) {
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  const fullEndpoint = endpointPath
    ? endpointPath.startsWith('http')
      ? endpointPath
      : `${origin}${endpointPath}`
    : null

  return (
    <Card>
      <CardHeader className='flex flex-row flex-wrap items-start justify-between gap-4'>
        <div className='space-y-1'>
          <div className='flex flex-wrap items-center gap-2'>
            <CardTitle>{setting.title}</CardTitle>
            <Badge variant={enabled ? 'default' : 'secondary'}>
              {enabled ? '已启用' : '已关闭'}
            </Badge>
            <Badge variant='outline' className='text-[11px]'>
              {sourceLabel[setting.source]} · v{setting.version}
            </Badge>
          </div>
          <CardDescription>{setting.description}</CardDescription>
        </div>

        {showMasterSwitch && onEnabledChange && (
          <div className='flex items-center gap-2'>
            <Label
              htmlFor={`switch-${setting.namespace}-${setting.key}`}
              className='text-xs text-muted-foreground'
            >
              启用开关
            </Label>
            <Switch
              id={`switch-${setting.namespace}-${setting.key}`}
              checked={enabled}
              onCheckedChange={onEnabledChange}
              disabled={saving}
            />
          </div>
        )}
      </CardHeader>

      <CardContent className='space-y-4'>
        {fullEndpoint && (
          <div className='flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs'>
            <span className='font-medium text-muted-foreground'>
              {endpointLabel ?? '回调地址'}
            </span>
            <CopyableText value={fullEndpoint} className='max-w-md' />
          </div>
        )}

        {children}

        {errorMessage && (
          <Alert variant='destructive'>
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        )}

        {testResult && (
          <Alert variant={testResult.ok ? 'default' : 'destructive'}>
            <AlertDescription className='flex items-center gap-2 text-xs'>
              {testResult.ok ? (
                <CheckCircle2 className='size-4 shrink-0 text-emerald-600' />
              ) : (
                <XCircle className='size-4 shrink-0' />
              )}
              <span>
                {testResult.message} ({testResult.latency_ms} ms)
              </span>
            </AlertDescription>
          </Alert>
        )}
      </CardContent>

      <CardFooter className='flex flex-wrap items-center justify-between gap-3 border-t pt-4'>
        <span className='text-xs text-muted-foreground'>
          {setting.updated_at
            ? `上次保存：${new Date(setting.updated_at).toLocaleString()}`
            : '尚未写入数据库'}
        </span>
        <div className='flex items-center gap-2'>
          {onTest && (
            <Button
              type='button'
              variant='outline'
              size='sm'
              disabled={saving || testing}
              onClick={onTest}
            >
              {testing ? (
                <Loader2 className='mr-1.5 size-3.5 animate-spin' />
              ) : (
                <FlaskConical className='mr-1.5 size-3.5' />
              )}
              测试连接
            </Button>
          )}
          <Button type='button' size='sm' disabled={saving} onClick={onSave}>
            {saving ? (
              <Loader2 className='mr-1.5 size-3.5 animate-spin' />
            ) : (
              <Save className='mr-1.5 size-3.5' />
            )}
            保存配置
          </Button>
        </div>
      </CardFooter>
    </Card>
  )
}
