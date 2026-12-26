import { useTranslation } from 'react-i18next'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { List, BookOpen } from 'lucide-react'
import { RunDecisionBar } from './RunDecisionBar'
import { useReadingPurposeStore } from '@/stores/readingPurposeStore'
import { useConfigStore } from '@/stores/configStore'
import type { ChapterData } from '@/services/epubProcessor'
import { memo, useState, useMemo, useLayoutEffect, useRef } from 'react'
import { useBookContextEstimate } from '@/hooks/useBookContextEstimate'
import { BookContextRebillDialog } from './BookContextRebillDialog'
import type { PreflightState } from '@/hooks/useBookFile'
import { usePreflightExcluded } from '@/hooks/usePreflight'
import { ChapterFlags, PreflightConfirmDialog, PreflightSummary } from './PreflightPanel'
import { RunBudgetInput, RunEstimateNote } from './RunEstimateNote'
import { parseRunLimit, type RunLimitDraft } from '@/services/runBudget'
import { getRunLimitDraft, prepareRunSetup } from '@/stores/runBudgetStore'
import { ConnectedReadingPurposePicker } from './ReadingPurposePicker'
import { ExtractionDepthPanel } from './ExtractionDepthPanel'
import { useDepthSelection } from './useDepthSelection'
import { ChapterSelectionControls } from './ChapterSelectionControls'

// 格式化字符数为 k 单位（一位小数）
function formatCharCount(count: number): string {
  const k = count / 1000
  return `${k.toFixed(1)}k`
}

interface ChapterSelectionSectionProps {
  extractedChapters: ChapterData[]
  bookData: { title: string; author: string } | null
  selectedChapters: Set<string>
  customPrompt: string
  processing: boolean
  extractingChapters: boolean
  /** 提取预检结论（缺省 = 没跑过预检，界面与旧版一致） */
  preflight?: PreflightState | null
  onChapterSelect: (chapterId: string, checked: boolean) => void
  onSelectAll: (checked: boolean) => void
  /** 一次性设置选中集合（筛选/范围模式用，避免 1 次清空 + N 次单选） */
  onSetSelection: (chapterIds: string[]) => void
  onCustomPromptChange: (value: string) => void
  onViewChapterContent: (chapter: ChapterData) => void
  onStartProcessing: () => void
  /** 这本书已有处理结果（云端摘要存在）：书级快照开启时开跑前提示会重新计费 */
  hasExistingResult?: boolean
  /** 本机是否有该书的章节总结缓存（书级快照开启时才查） */
  checkLocalResult?: () => Promise<boolean>
  file?: File | null
  getBookId?: () => Promise<string | null>
}

export const ChapterSelectionSection = memo(function ChapterSelectionSection({
  extractedChapters,
  bookData,
  selectedChapters,
  customPrompt,
  processing,
  extractingChapters,
  preflight,
  onChapterSelect,
  onSelectAll,
  onSetSelection,
  onCustomPromptChange,
  onViewChapterContent,
  onStartProcessing,
  hasExistingResult = false,
  checkLocalResult,
  file,
  getBookId,
}: ChapterSelectionSectionProps) {
  const { t, i18n } = useTranslation()
  const zh = !i18n.language?.startsWith('en')
  const purpose = useReadingPurposeStore(s => s.purpose)
  const [expanded, setExpanded] = useState(false)
  const [filter, setFilter] = useState<'issues' | 'selected' | null>(null)
  const visible = extractedChapters.filter(chapter => filter === 'issues'
    ? preflight?.report?.chapterFindings[chapter.id]?.length
    : filter !== 'selected' || selectedChapters.has(chapter.id))
  const block = preflight?.report?.findings.find(f => f.severity === 'block')
  // 密钥只在服务端：这里看「当前模型是否有可用凭据」，而不是明文 apiKey
  const hasCredentials = useConfigStore(({ aiConfig, ai }) => {
    const provider = ai.providers.find(p => p.id === aiConfig.providerId)
    const model = provider?.models.find(m => m.id === aiConfig.model)
    return aiConfig.hasCredentials === true && !!aiConfig.model && model?.enabled !== false
  })

  const model = useConfigStore(state => state.aiConfig.model)

  const [confirmOpen, setConfirmOpen] = useState(false)

  // 书级上下文快照开启时：预估单列快照增量；对已有结果的书开跑前确认会重新计费
  const [rebillOpen, setRebillOpen] = useState(false)
  const depthSelection = useDepthSelection(extractedChapters, selectedChapters, file)
  const { estimate, baseline, bookContextOn, detailed, pricingKnown, pending, failed, retry, config } = useBookContextEstimate({
    extractedChapters, selectedChapters, bookData, customPrompt, file, getBookId, depths: depthSelection.depths,
  })
  const [input, setInput] = useState<{ file: File; draft: RunLimitDraft }>()
  const draft = input?.file === file ? input?.draft : file ? getRunLimitDraft(file) : undefined
  const invalidLimit = parseRunLimit(draft, pricingKnown) === null
  const disabled = !hasCredentials || pending || failed || invalidLimit ||
    extractedChapters.length === 0 || processing || extractingChapters || selectedChapters.size === 0
  // 等待本机历史探测期间选择或配置已改变时，不能沿用旧预估启动。
  const active = useRef<object | null>(null)
  const setup = useMemo(() => ({ file, draft, estimate, config }), [file, draft, estimate, config])
  useLayoutEffect(() => {
    active.current = disabled ? null : setup
    return () => { active.current = null }
  }, [setup, disabled])
  const start = () => {
    if (active.current !== setup) return
    if (file && detailed) prepareRunSetup(file, detailed, draft, config)
    onStartProcessing()
  }
  // 已有结果 = 云端有摘要，或本机有本书的章节总结条目（只枚举键，零费用）
  const startOrConfirmRebill = async () => {
    const existing = bookContextOn && (hasExistingResult || (await checkLocalResult?.().catch(() => false)))
    if (active.current !== setup) return
    if (existing) setRebillOpen(true)
    else start()
  }

  const preflightExcluded = usePreflightExcluded(preflight, extractedChapters, selectedChapters, model)

  // 计算每个章节的字符数
  const chapterCharCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    extractedChapters.forEach(chapter => {
      counts[chapter.id] = chapter.content?.length || 0
    })
    return counts
  }, [extractedChapters])

  const handleStartProcessing = () => {
    if (disabled) return
    // 整书阻断（疑似扫描件、全书乱码）：先说明原因，用户选「忽略并继续」才往下走
    if (preflight?.report?.blocked) {
      setConfirmOpen(true)
      return
    }
    void startOrConfirmRebill()
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <List className="h-5 w-5" />
          {t('chapters.title')}
        </CardTitle>
        <CardDescription className="break-words">
          {bookData?.title} - {bookData?.author} | {t('chapters.totalChapters', { count: extractedChapters.length })} · {t('chapters.selectedChapters', { count: selectedChapters.size })}
        </CardDescription>
        <ChapterSelectionControls
          extractedChapters={extractedChapters}
          selectedChapters={selectedChapters}
          chapterCharCounts={chapterCharCounts}
          formatCharCount={formatCharCount}
          onSelectAll={onSelectAll}
          onSetSelection={onSetSelection}
        />
      </CardHeader>
      <CardContent className="space-y-4">
        <PreflightSummary preflight={preflight ?? null} />
        <div className="flex flex-wrap items-center gap-1">
          <Button variant={filter === 'issues' ? 'secondary' : 'outline'} size="sm"
            aria-pressed={filter === 'issues'} onClick={() => setFilter(filter === 'issues' ? null : 'issues')}>
            {zh ? '只看有问题的章' : 'Flagged only'}
          </Button>
          <Button variant={filter === 'selected' ? 'secondary' : 'outline'} size="sm"
            aria-pressed={filter === 'selected'} onClick={() => setFilter(filter === 'selected' ? null : 'selected')}>
            {zh ? '只看已选' : 'Selected only'}
          </Button>
          <Button variant="ghost" size="sm" className="ml-auto" aria-expanded={expanded}
            aria-controls="chapter-list" onClick={() => setExpanded(!expanded)}>
            {expanded ? (zh ? '收起' : 'Collapse') : (zh ? '展开全部' : 'Expand all')}
          </Button>
        </div>
        <div id="chapter-list" tabIndex={-1} className={`grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2 ${expanded ? '' : 'max-h-[42dvh] overflow-y-auto'}`}>
          {!visible.length && <p className="t-note text-muted-foreground">{zh ? '没有符合条件的章节' : 'No matching chapters'}</p>}
          {visible.map((chapter) => {
            const charCount = chapterCharCounts[chapter.id] || 0

            return (
              <div
                key={chapter.id}
                className="flex min-w-0 items-center gap-2 p-2 bg-muted rounded-lg hover:bg-accent transition-colors"
              >
                <Checkbox
                  id={`chapter-${chapter.id}`}
                  checked={selectedChapters.has(chapter.id)}
                  onCheckedChange={(checked) => onChapterSelect(chapter.id, checked as boolean)}
                />
                <div className="min-w-0 flex-1">
                  <Label
                    htmlFor={`chapter-${chapter.id}`}
                    className="text-sm truncate cursor-pointer block"
                    title={chapter.title}
                  >
                    {chapter.title}
                  </Label>
                  <ChapterFlags findings={preflight?.report?.chapterFindings[chapter.id]} />
                </div>
                <span className="text-xs text-muted-foreground whitespace-nowrap">
                  {formatCharCount(charCount)}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onViewChapterContent(chapter)}
                  aria-label={t('chapters.viewChapterContent', { title: chapter.title })}
                  title={t('chapters.viewChapterContent', { title: chapter.title })}
                >
                  <BookOpen className="h-3.5 w-3.5" />
                </Button>
              </div>
            )
          })}
        </div>

        {config.processingOptions.processingMode === 'summary' &&
          <ExtractionDepthPanel {...depthSelection} selected={selectedChapters} chapters={extractedChapters}
            book={JSON.stringify([bookData?.title, bookData?.author, file?.name, file?.size])} zh={zh}
            disabled={processing || extractingChapters} detailed={detailed} baseline={baseline} />}
        <details className="space-y-3 rounded-lg border p-3">
          <summary className="cursor-pointer text-sm font-medium">
            {zh ? '提炼偏好' : 'Preferences'}
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {t('readingPurpose.label')}{zh ? '：' : ': '}{t(`readingPurpose.${purpose}`)}
              {' · '}{customPrompt.trim() ? (zh ? '已有补充说明' : 'Instructions added') : (zh ? '无补充说明' : 'No instructions')}
            </span>
          </summary>
          <ConnectedReadingPurposePicker disabled={processing || extractingChapters} />
        <div className="space-y-2">
          <Label htmlFor="custom-prompt" className="text-sm font-medium">
            {t('chapters.customPrompt')}
          </Label>
          <Textarea
            id="custom-prompt"
            placeholder={t('chapters.customPromptPlaceholder')}
            value={customPrompt}
            onChange={(e) => onCustomPromptChange(e.target.value)}
            className="min-h-20 resize-none"
            disabled={processing || extractingChapters}
          />
          <p className="text-xs text-muted-foreground">
            {t('chapters.customPromptDescription')}
          </p>
        </div>

        </details>
        {pending ? (
          <p className="text-xs text-muted-foreground" role="status">
            {i18n.language?.startsWith('en') ? 'Checking reusable results…' : '正在核对可复用结果…'}
          </p>
        ) : failed ? (
          <Button type="button" size="sm" variant="outline" onClick={retry}>
            {i18n.language?.startsWith('en') ? 'Estimate failed, retry' : '预估未完成，重新核对'}
          </Button>
        ) : <RunEstimateNote estimate={estimate} selectedCount={selectedChapters.size} excluded={preflightExcluded} />}
        {file && getBookId && <RunBudgetInput draft={draft} pricingKnown={pricingKnown}
          onChange={next => setInput({ file, draft: next })} />}

        <RunDecisionBar count={selectedChapters.size} total={extractedChapters.length}
          estimate={estimate} pending={pending} failed={failed} retry={retry}
          invalidLimit={invalidLimit} hasCredentials={hasCredentials} disabled={disabled}
          processing={processing} extracting={extractingChapters}
          onChoose={() => {
            setFilter(null)
            const list = document.getElementById('chapter-list')
            list?.focus()
            list?.scrollIntoView({ block: 'center' })
          }}
          blockedReason={block && t(`preflight.rule.${block.rule}`)} onStart={handleStartProcessing} />
        <PreflightConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          findings={preflight?.report?.findings.filter(f => f.severity === 'block') ?? []}
          onConfirm={() => void startOrConfirmRebill()}
        />
        <BookContextRebillDialog open={rebillOpen && !disabled} onOpenChange={setRebillOpen} estimate={estimate} onConfirm={start} />
      </CardContent>
    </Card>
  )
})
