import { useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { toast } from 'sonner'
import { type SdkTab } from '@/lib/sdk-snippets'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

export function SdkExamples({ tabs }: { tabs: SdkTab[] }) {
  const [copiedId, setCopiedId] = useState<string | null>(null)

  useEffect(() => {
    if (!copiedId) return
    const timer = setTimeout(() => setCopiedId(null), 1500)
    return () => clearTimeout(timer)
  }, [copiedId])

  async function copy(tab: SdkTab) {
    try {
      await navigator.clipboard.writeText(tab.code)
      setCopiedId(tab.id)
    } catch {
      toast.error('复制失败，请手动选择文本复制')
    }
  }

  if (tabs.length === 0) {
    return (
      <p className='text-sm text-muted-foreground'>该模型暂无接入代码示例。</p>
    )
  }
  return (
    <Tabs key={tabs[0].id} defaultValue={tabs[0].id} className='gap-3'>
      <TabsList className='flex-wrap'>
        {tabs.map((tab) => (
          <TabsTrigger key={tab.id} value={tab.id}>
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab) => (
        <TabsContent key={tab.id} value={tab.id}>
          <div className='relative rounded-lg border bg-muted/40 p-4'>
            <Button
              size='sm'
              variant='ghost'
              className='absolute top-2 right-2'
              onClick={() => void copy(tab)}
            >
              {copiedId === tab.id ? <Check /> : <Copy />}
              {copiedId === tab.id ? '已复制' : '复制'}
            </Button>
            <pre className='overflow-x-auto font-mono text-xs leading-relaxed'>
              {tab.code}
            </pre>
          </div>
        </TabsContent>
      ))}
    </Tabs>
  )
}
