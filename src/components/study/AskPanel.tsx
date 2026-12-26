import { useDeferredValue, useEffect, useMemo, useRef, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { offerUndo } from '@/lib/undo'
import { Loader2, Send, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { useStudyStore } from '@/study/studyStore'
import { buildAskMaterials, type AskGrounding } from '@/study/askMaterials'
import { askMaterialsInput } from '@/study/askInput'
import { extractSourceCitations } from '@/study/retrieve'
import { estimateRun } from '@/services/runEstimate'
import { getAskBookPrompt } from '@/services/prompts/study'
import { useConfigStore } from '@/stores/configStore'
import type { BookSummary } from '@/types/book'
import type { TraceSourceProps } from '@/components/workspace/useSummaryTraceback'
import type { BookTextIndexState } from '@/hooks/useBookTextIndex'
import { resolveSelectionMaterial, selectionQuestion } from '@/study/selectionAsk'
import { AskAnswer } from './AskAnswer'
import { AskAttachment, AskLiveAnswer, SelectionQuote } from './AskSelectionParts'
import { AskBasisNote } from './AskBasisNote'
import { ChapterPeek } from './ChapterPeek'
import { RunEstimateLine } from './RunEstimateLine'

interface Props {
  bookSummary: BookSummary
  onJumpChapter: (chapterId: string) => void
  /** 原文能力（三态、原文章、映射、跳到原文位置）；不传即只依据总结 */
  trace?: TraceSourceProps
  /** 本书原文索引；不传即只依据总结 */
  textIndex?: BookTextIndexState
}

/**
 * 问书：依据章节总结 + 原文片段回答，答案里的【章节】与〔原n〕可点击跳转。
 * 每次提问调用一次模型（用户主动触发），发送前显示用量预估；对话只存内存，换书即清空。
 */
export function AskPanel({ bookSummary, onJumpChapter, trace, textIndex }: Props) {
  const { t } = useTranslation()
  const { chat, bookKey, running, ask, clearChat, cancelAsk, askDraft, clearAskSelection } = useStudyStore()
  const clear = () => {
    if (!chat.length || running.ask) return
    clearChat()
    offerUndo(t('actions.chatCleared'), () => {
      const state = useStudyStore.getState()
      if (bookKey !== state.bookKey) {
        toast.info(t('actions.bookChanged'))
        return
      }
      // 清空后可能又问了新问题，按原流水号还原，保留在途回答。
      useStudyStore.setState({ chat: [...chat, ...state.chat].sort((a, b) => a.id - b.id) })
    })
  }
  const model = useConfigStore((s) => s.aiConfig.model)
  const text = askDraft?.prefill ?? ''
  // 草稿随当前书留在内存。关闭抽屉或切换页签会卸载面板，不能只存在组件里。
  const editDraft = (prefill: string) => useStudyStore.setState({
    askDraft: { selection: askDraft?.selection ?? null, seq: askDraft?.seq ?? 0, prefill, edited: true },
  })
  const endRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const selection = askDraft?.selection ?? null

  // 选区工具条「问 AI / 解释」：预填（问 AI 为空）并聚焦输入框，不发送
  const draftSeq = askDraft?.seq
  useEffect(() => {
    if (!draftSeq) return
    inputRef.current?.focus()
  }, [draftSeq])

  // 选区的强制材料：发送与预估同一份
  const selectionMaterial = useMemo(
    () => (selection ? resolveSelectionMaterial(selection, { chapters: bookSummary.chapters, sources: trace?.sources, mappings: trace?.mappings }) : null),
    [selection, bookSummary.chapters, trace?.sources, trace?.mappings]
  )
  const titleOf = (id: string) => bookSummary.chapters.find((c) => c.id === id)?.title ?? id

  // 原文就绪才给原文检索能力；否则 ask 退回只用总结（答案旁标「仅依据总结」）
  const grounding = useMemo<AskGrounding | null>(
    () =>
      trace && textIndex && trace.sourceState.status === 'ready'
        ? { status: textIndex.status, index: textIndex.index, sources: trace.sources ?? [], mappings: trace.mappings }
        : null,
    [trace, textIndex]
  )

  // 发送前预估：与发送走同一个材料组装函数；输入停顿后再算，打字不卡
  const draft = useDeferredValue(text.trim())
  const estimate = useMemo(() => {
    if (!draft) return null
    const m = buildAskMaterials(askMaterialsInput(bookSummary, draft, chat, grounding, selectionMaterial))
    return estimateRun([getAskBookPrompt(), m.overall, m.excerpts, m.context, m.history, selectionQuestion(draft, selection)], model)
  }, [draft, bookSummary, chat, grounding, model, selection, selectionMaterial])

  // 新回答出现时滚到底（尊重 reduced-motion：不用平滑滚动）
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' })
  }, [chat])

  const send = () => {
    const q = text.trim()
    if (!q || running.ask) return
    void ask(bookSummary, q, grounding, selection && selectionMaterial ? { selection, material: selectionMaterial } : null)
    clearAskSelection()
  }
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter 发送；Shift+Enter 换行；输入法组字中不发送
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      send()
    }
  }

  return (
    // h-full：撑满对照栏的纵向空间，输入框贴底、对话在中间滚动，而不是只占内容那么高
    <div className="flex h-full min-h-[18rem] flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{t('study.ask.hint')}</p>
        {chat.length > 0 && (
          <Button variant="ghost" size="xs" className="shrink-0" disabled={running.ask} onClick={clear}>
            <Trash2 className="size-3.5" />
            {t('study.ask.clear')}
          </Button>
        )}
      </div>

      <ol className="flex-1 space-y-3" aria-live="polite">
        {chat.length === 0 && <li className="py-6 text-center text-sm text-muted-foreground">{t('study.ask.empty')}</li>}
        {chat.map((turn) => {
          const snippets = turn.snippets ?? []
          const cited = extractSourceCitations(turn.answer ?? '', snippets.length).map((n) => snippets[n - 1])
          return (
            <li key={turn.id} className="space-y-1.5">
              <div className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-sm bg-primary px-3 py-1.5 text-sm text-primary-foreground">
                {turn.selection && <SelectionQuote selection={turn.selection} />}
                <p>{turn.question}</p>
              </div>
              <div className={cn('max-w-[95%] rounded-2xl rounded-bl-sm border bg-card px-3 py-2 text-sm leading-relaxed', turn.error && turn.error !== 'aborted' && 'border-destructive-border')}>
                {turn.pending ? (
                  <AskLiveAnswer partial={turn.partial} retrying={turn.retrying} chapters={bookSummary.chapters} onJumpChapter={onJumpChapter} />
                ) : turn.error === 'aborted' && turn.partial ? (
                  <AskLiveAnswer partial={turn.partial} aborted chapters={bookSummary.chapters} onJumpChapter={onJumpChapter} />
                ) : turn.error ? (
                  <span className="text-destructive">{turn.error === 'aborted' ? t('study.ask.aborted') : t('study.failed', { error: turn.error })}</span>
                ) : (
                  <>
                    <AskAnswer answer={turn.answer ?? ''} chapters={bookSummary.chapters} onJumpChapter={onJumpChapter} snippets={snippets} onJumpSource={trace?.jumpToSource} />
                    {(turn.citations.length > 0 || cited.length > 0) && (
                      <div className="mt-2 flex flex-wrap items-start gap-1.5 border-t pt-2">
                        <span className="shrink-0 text-xs leading-snug text-muted-foreground">{t('study.ask.sources')}</span>
                        {turn.citations.map((id) => (
                          <ChapterPeek key={id} chapterId={id} chapters={bookSummary.chapters}>
                            <button type="button" onClick={() => onJumpChapter(id)} className="max-w-full whitespace-normal break-words rounded-md border px-2 py-0.5 text-left text-xs leading-snug hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring">
                              {titleOf(id)}
                            </button>
                          </ChapterPeek>
                        ))}
                        {cited.map((s) => (
                          <button
                            key={`src-${s.n}`}
                            type="button"
                            onClick={() => trace?.jumpToSource(s.locator)}
                            title={s.text.slice(0, 120)}
                            className="max-w-full whitespace-normal break-words rounded-md border border-dashed px-2 py-0.5 text-left text-xs leading-snug hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                          >
                            {t('askGrounding.sourceChip', { n: s.n, title: s.title })}
                          </button>
                        ))}
                      </div>
                    )}
                    {turn.basis && <AskBasisNote basis={turn.basis} />}
                  </>
                )}
              </div>
            </li>
          )
        })}
        <div ref={endRef} />
      </ol>

      <div className="sticky bottom-0 space-y-1 bg-background/90 pt-1 backdrop-blur">
        {selection && <AskAttachment selection={selection} onRemove={() => useStudyStore.setState({
          askDraft: { selection: null, seq: 0, prefill: text, edited: askDraft?.edited },
        })} />}
        {estimate && <RunEstimateLine tokens={estimate.inputTokens + estimate.outputTokens} costRMB={estimate.costRMB} />}
        <div className="flex items-end gap-2">
          <Textarea
            ref={inputRef}
            value={text}
            onChange={(e) => editDraft(e.target.value)}
            onKeyDown={onKeyDown}
            rows={2}
            placeholder={t('study.ask.placeholder')}
            aria-label={t('study.ask.placeholder')}
            className="min-h-10 resize-none"
          />
          {running.ask ? (
            <Button size="icon" variant="outline" className="size-10 shrink-0" onClick={cancelAsk} aria-label={t('study.cancel')} title={t('study.cancel')}>
              <Loader2 className="size-4 animate-spin" />
            </Button>
          ) : (
            <Button size="icon" className="size-10 shrink-0" disabled={!text.trim()} onClick={send} aria-label={t('study.ask.send')} title={t('study.ask.send')}>
              <Send className="size-4" />
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
