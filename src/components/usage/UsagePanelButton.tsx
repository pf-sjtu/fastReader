// 状态栏里的用量入口：图标 + token 数（宽顶栏才显示数字），点开用量面板。
// 顶栏降级约定：图标始终保留，数字只在顶栏容器 ≥1180px 时出现（与原来模型切换器旁的 token 数同一断点）。
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BarChart3 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { UsagePanel } from './UsagePanel'
import { fmtCompact } from './usageViews'

export function UsagePanelButton({ tokenUsage = 0 }: { tokenUsage?: number }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="shrink-0 gap-1.5 px-2 font-normal text-muted-foreground"
        title={t('usage.entry')}
        aria-label={tokenUsage > 0 ? `${t('usage.entry')} ${fmtCompact(tokenUsage)}` : t('usage.entry')}
        onClick={() => setOpen(true)}
      >
        <BarChart3 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {tokenUsage > 0 && <span className="hidden text-xs @[1180px]:inline-flex">{fmtCompact(tokenUsage)}</span>}
      </Button>
      {open && <UsagePanel open={open} onOpenChange={setOpen} />}
    </>
  )
}
