import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useConfigStore } from '@/stores/configStore'
import { needsStudyPart, QUIZ_DEFAULT_COUNT, useStudyStore } from '@/study/studyStore'
import { bookKeyOf } from '@/services/artifacts/envelope'
import { estimateRun, formatCount } from '@/services/runEstimate'
import { resolvePostProcessLimits } from '@/services/ai/outputBudget'
import { prepareChapterSummariesForPostProcess, quizVars, studyKitVars, usableChapters } from '@/services/ai/promptInputs'
import { QUIZ_FORMAT, STUDY_KIT_FORMAT } from '@/services/ai/structured'
import { getQuizPrompt, getStudyKitPrompt } from '@/services/prompts'
import { getLanguageInstruction } from '@/services/prompts/utils'
import { renderPrompt } from '@/services/prompts/render'
import { promptChapters } from '@/utils/chapterResults'
import type { BookSummary } from '@/types/book'

interface Props { book: BookSummary; fp: string }

/** 与 studyCalls 一样先压缩全书材料，再按 30 章分批。提示词、语言和结构化格式逐次计入。 */
export function StudyQuote({ book, fp }: Props) {
  const { t, i18n } = useTranslation()
  const zh = i18n.language.startsWith('zh')
  const { model, contextWindow, maxOutputTokens } = useConfigStore(s => s.aiConfig)
  const language = useConfigStore(s => s.processingOptions.outputLanguage)
  const data = useStudyStore(s => s.data)
  const kit = needsStudyPart(data, 'kit', fp)
  const quiz = needsStudyPart(data, 'quiz', fp)
  const estimate = useMemo(() => {
    if (!kit && !quiz) return null
    const limits = resolvePostProcessLimits(contextWindow, maxOutputTokens)
    const chapters = prepareChapterSummariesForPostProcess(usableChapters(promptChapters(book.chapters)), limits.chapters)
      .map(({ title, summary }) => ({ title, summary }))
    if (!chapters.length) return null
    const system = getLanguageInstruction(language)
    const prompts: string[] = []
    if (kit) {
      for (let i = 0; i < chapters.length; i += 30) {
        prompts.push(system, renderPrompt(getStudyKitPrompt(), studyKitVars(book.title, chapters.slice(i, i + 30))), JSON.stringify(STUDY_KIT_FORMAT))
      }
    }
    if (quiz) prompts.push(system, renderPrompt(getQuizPrompt(), quizVars(book.title, QUIZ_DEFAULT_COUNT, chapters)), JSON.stringify(QUIZ_FORMAT))
    return estimateRun(prompts, model)
  }, [book.chapters, book.title, model, contextWindow, maxOutputTokens, language, kit, quiz])
  if (!estimate) return null
  const parts = [kit && t('study.tabs.study'), quiz && t('study.tabs.quiz')].filter(Boolean).join(zh ? '和' : ' & ')
  const tokens = formatCount(estimate.inputTokens + estimate.outputTokens)
  const cost = estimate.costRMB
  return (
    <div className="space-y-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
      <p>{zh ? '本书补齐' : 'Generate for this book'} {parts} · {model || (zh ? '未选择模型' : 'No model selected')}</p>
      <p>{cost === null
        ? (zh ? `预计约 ${tokens} tokens，价格未知` : `About ${tokens} tokens, price unknown`)
        : t('study.estimate.withCost', { tokens, cost: cost < 0.01 ? '<0.01' : cost.toFixed(2) })}</p>
    </div>
  )
}

export function StudyScope() {
  const { i18n } = useTranslation()
  return <p className="text-xs text-muted-foreground">{i18n.language.startsWith('zh')
    ? '开启后，本机打开任何书时都会自动补齐缺失或过期的速读和自测，可能产生费用。已答过的自测会保留。'
    : 'On this device, fill missing or outdated digests and quizzes for all books. Charges may apply. Answered quizzes are kept.'}</p>
}

/** 工作台浮层，不抢焦点、不阻塞阅读。关闭与仅本次均不写偏好。 */
export function StudyConsent({ book, fp }: Props) {
  const { t, i18n } = useTranslation()
  const zh = i18n.language.startsWith('zh')
  const [dismissed, setDismissed] = useState(false)
  const scope = useRef<AbortController | null>(null)
  useEffect(() => () => scope.current?.abort(), [])
  const eligible = useStudyStore(s => !s.auto && !s.autoChosen && s.bookKey === fp && s.artifactBookKey === bookKeyOf(book)
    && s.fillReady && s.sync !== 'syncing' && s.sync !== 'newer' && !Object.values(s.running).some(Boolean)
    && (needsStudyPart(s.data, 'kit', fp) || needsStudyPart(s.data, 'quiz', fp)))
  if (dismissed || !eligible || !usableChapters(promptChapters(book.chapters)).length) return null
  const close = () => setDismissed(true)
  const once = () => {
    close()
    scope.current = new AbortController()
    void useStudyStore.getState().autoGenerate(book, { once: true, signal: scope.current.signal })
  }
  const title = zh ? '生成学习材料？' : 'Generate study materials?'
  return (
    <aside aria-label={title} onKeyDown={e => { if (e.key === 'Escape') close() }}
      className="fixed inset-x-3 bottom-3 z-30 ml-auto max-h-[60dvh] max-w-sm space-y-2 overflow-y-auto rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg">
      <div className="flex items-center justify-between gap-2">
        <h3 className="t-label">{title}</h3>
        <Button type="button" variant="ghost" size="icon-xs" aria-label={t('common.close')} onClick={close}><X /></Button>
      </div>
      <StudyQuote book={book} fp={fp} />
      <StudyScope />
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={once}>{zh ? '仅本次生成' : 'Generate once'}</Button>
        <Button type="button" variant="outline" size="sm" onClick={() => useStudyStore.getState().setAuto(true)}>{zh ? '以后自动补齐' : 'Enable automatic generation'}</Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => useStudyStore.getState().setAuto(false)}>{zh ? '暂不生成' : 'Not now'}</Button>
      </div>
    </aside>
  )
}
