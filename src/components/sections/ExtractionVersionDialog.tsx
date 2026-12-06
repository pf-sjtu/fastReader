/**
 * 提取规则升级的二选一确认框：有处理记录的书默认「沿用原提取」（已处理章节命中缓存、不再计费），
 * 用户明确选择才「按新规则重新提取」（章节正文变化，会重新计费），并给出预估。
 */
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { estimateRun, formatCount } from '@/services/runEstimate'

export interface ExtractionVersionDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  format: 'pdf' | 'epub' | null
  /** 不是「有处理记录」，而是云端状态暂时查不到（WebDAV 未连上 / 读取失败） */
  cloudUnknown?: boolean
  /** 当前选中章节的正文（按旧规则提取的；新规则下的篇幅相近，只作量级参考） */
  contents: readonly string[]
  model: string | undefined
  onKeep: () => void
  onUpgrade: () => void
}

export function ExtractionVersionDialog({ open, onOpenChange, format, cloudUnknown, contents, model, onKeep, onUpgrade }: ExtractionVersionDialogProps) {
  const { t } = useTranslation()
  const est = useMemo(() => estimateRun(contents, model), [contents, model])
  const cost = est.costRMB === null ? t('extractionVersion.costUnknown') : `¥${est.costRMB.toFixed(2)}`
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid="extraction-version-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{t('extractionVersion.title')}</AlertDialogTitle>
          <AlertDialogDescription className="break-words">{t(cloudUnknown ? 'extractionVersion.bodyCloudUnknown' : 'extractionVersion.body')}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="min-w-0 space-y-2 rounded-md border p-3">
          <p className="font-medium break-words">{t('extractionVersion.upgradeTitle')}</p>
          <p className="t-note text-muted-foreground break-words">
            {t(format === 'pdf' ? 'extractionVersion.pdfRules' : 'extractionVersion.epubRules')}
          </p>
          <p className="t-note text-warning break-words" data-testid="extraction-version-estimate">
            {t(format === 'pdf' ? 'extractionVersion.estimatePdf' : 'extractionVersion.estimateEpub', {
              chapters: est.chapters,
              tokens: formatCount(est.inputTokens + est.outputTokens),
              cost,
            })}
          </p>
          <p className="t-note text-muted-foreground break-words">{t('extractionVersion.reselectHint')}</p>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.cancel', { defaultValue: '取消' })}</AlertDialogCancel>
          <Button variant="outline" className="h-auto whitespace-normal" onClick={onUpgrade} data-testid="extraction-version-upgrade">
            {t('extractionVersion.upgrade')}
          </Button>
          <Button className="h-auto whitespace-normal" onClick={onKeep} autoFocus data-testid="extraction-version-keep">
            {t('extractionVersion.keep')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
