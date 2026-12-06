/**
 * 提取预检的界面件：整书结论（置顶）、章节行上的章级标记、「整书阻断」时的确认弹窗。
 * 规则与数值在 services/preflight，这里只负责呈现；预检只判断，不改章节文本。
 */
import { useTranslation } from 'react-i18next'
import { usePreflightTranslate } from '@/hooks/usePreflight'
import { ShieldAlert } from 'lucide-react'
import { Hint } from '@/components/ui/hint'
import { StatusBadge } from '@/components/ui/status-badge'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { describeFinding, describeValue, ruleLabel } from '@/services/preflight/describe'
import type { PreflightFinding } from '@/services/preflight/rules'
import type { PreflightState } from '@/hooks/useBookFile'

/** 页眉行等补充信息：只对「重复页眉页脚」展示命中的那几行 */
function FindingDetail({ finding }: { finding: PreflightFinding }) {
  const { t } = useTranslation()
  if (finding.rule !== 'repeatedHeader' || !finding.detail) return null
  return <p className="t-note text-muted-foreground break-words">{t('preflight.headerLines', { lines: finding.detail })}</p>
}

/** 选章步骤顶部的整书结论；干净的书不渲染任何东西 */
export function PreflightSummary({ preflight }: { preflight: PreflightState | null }) {
  const { t } = useTranslation()
  const tr = usePreflightTranslate()
  if (!preflight) return null
  if (!preflight.report) {
    return <Hint data-testid="preflight-incomplete" className="t-note">{t('preflight.incomplete')}</Hint>
  }
  const { report } = preflight
  const chapterFlagged = Object.keys(report.chapterFindings).length
  if (report.bookFindings.length === 0 && chapterFlagged === 0) return null

  return (
    <Hint
      boxed
      tone={report.blocked ? 'danger' : 'warning'}
      className="min-w-0 space-y-1.5"
      data-testid="preflight-summary"
    >
      <p className="flex items-center gap-1.5 font-medium">
        <ShieldAlert className="h-4 w-4 shrink-0" />
        <span className="min-w-0 break-words">{report.blocked ? t('preflight.blockedTitle') : t('preflight.warnTitle')}</span>
      </p>
      {report.bookFindings.length > 0 && (
        <ul className="space-y-1 break-words">
          {report.bookFindings.map((f) => (
            <li key={f.rule + (f.detail ?? '')}>
              <span>{describeFinding(f, tr)}</span>
              <FindingDetail finding={f} />
            </li>
          ))}
        </ul>
      )}
      {chapterFlagged > 0 && <p className="t-note break-words">{t('preflight.chapterFlagged', { count: chapterFlagged })}</p>}
    </Hint>
  )
}

/** 章节行上的章级标记：空章 / 乱码用危险色，其余警告色；换行放在章名下面，不挤占章名 */
export function ChapterFlags({ findings }: { findings: readonly PreflightFinding[] | undefined }) {
  const tr = usePreflightTranslate()
  if (!findings?.length) return null
  return (
    <div className="mt-1 flex flex-wrap gap-1" data-testid="preflight-chapter-flags">
      {findings.map((f) => (
        <StatusBadge
          key={f.rule}
          tone={f.rule === 'empty' || f.rule === 'garbled' ? 'danger' : 'warning'}
          title={`${ruleLabel(f.rule, tr)}：${describeValue(f, tr)}`}
        >
          {ruleLabel(f.rule, tr)}
        </StatusBadge>
      ))}
    </div>
  )
}

/** 整书阻断时点「开始处理」先出现：说明原因，只有「忽略并继续」才往下走 */
export function PreflightConfirmDialog({
  open,
  onOpenChange,
  findings,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  findings: readonly PreflightFinding[]
  onConfirm: () => void
}) {
  const { t } = useTranslation()
  const tr = usePreflightTranslate()
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('preflight.confirmTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t('preflight.confirmBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="space-y-1 break-words text-sm">
          {findings.map((f) => (
            <li key={f.rule + (f.detail ?? '')}>{describeFinding(f, tr)}</li>
          ))}
        </ul>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('preflight.confirmBack')}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{t('preflight.confirmIgnore')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
