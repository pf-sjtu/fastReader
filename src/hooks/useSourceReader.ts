/**
 * 「读原文」与「跳到原文位置」：总结章 → 原文章的映射 + 原文三态下的退化行为。
 *
 * 为什么不再按 id 精确查找：云端 / 历史加载的结果章 id 是 `cloud-N` / `history-N`，
 * 本机提取的原文章 id 是 `chapter-N`，按 id 找必然落空（旧行为：静默无反应）。
 * 现在：原文加载中 → 排队，就绪后自动打开；不可用 → 说明原因；未映射 → 说明找不到对应原文章；不猜。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { ChapterData } from '@/services/epubProcessor'
import { SOURCE_REASON_KEYS, type SourceState } from '@/services/source/availability'
import type { SourceJumpTarget } from '@/services/source/jumpDom'
import { resolveLocator, splitBlocks, type SourceLocator } from '@/services/source/locator'
import { mappingFor, resolveSourceChapters, type ResultChapterLike } from '@/services/source/mapping'

export type SourceNotice = 'loading' | 'unavailable' | 'unmapped'

type Pending = { type: 'read'; resultId: string } | { type: 'jump'; locator: SourceLocator }

interface Options {
  results: readonly ResultChapterLike[]
  extractedChapters: readonly ChapterData[] | null | undefined
  sourceState: SourceState
  openChapter: (chapter: ChapterData) => void
}

export function useSourceReader({ results, extractedChapters, sourceState, openChapter }: Options) {
  const { t } = useTranslation()
  const [notice, setNotice] = useState<SourceNotice | null>(null)
  const [jumpTarget, setJumpTarget] = useState<SourceJumpTarget | undefined>()
  /** 每次请求递增：让工作台在对照栏收起 / 已是同一章时仍然重新展开并切到原文页签 */
  const [requestNonce, setRequestNonce] = useState(0)
  const pending = useRef<Pending | null>(null)
  const nonce = useRef(0)

  const sources = extractedChapters
  const mappings = useMemo(() => resolveSourceChapters(results, sources ?? []), [results, sources])

  const reasonText = useCallback(
    () => (sourceState.status === 'unavailable' ? t(SOURCE_REASON_KEYS[sourceState.reason]) : ''),
    [sourceState, t]
  )

  /** 三态闸门：返回 true 表示可以继续；否则已排队 / 已提示 */
  const gate = useCallback(
    (job: Pending): boolean => {
      setRequestNonce((n) => n + 1)
      if (sourceState.status === 'ready') return true
      if (sourceState.status === 'loading') {
        pending.current = job
        setNotice('loading')
        toast.info(t('sourceState.queued'))
        return false
      }
      pending.current = null
      setNotice('unavailable')
      toast.error(t('sourceState.unavailableToast', { reason: reasonText() }))
      return false
    },
    [sourceState, t, reasonText]
  )

  const run = useCallback(
    (job: Pending) => {
      if (job.type === 'read') {
        const { sourceId } = mappingFor(mappings, job.resultId)
        const chapter = sourceId ? sources?.find((c) => c.id === sourceId) : undefined
        if (!chapter) {
          setNotice('unmapped')
          toast.warning(t('sourceState.unmappedToast'))
          return
        }
        setNotice(null)
        openChapter(chapter)
        return
      }
      const { locator } = job
      const chapter = sources?.find((c) => c.id === locator.chapter)
      if (!chapter) {
        setNotice('unmapped')
        toast.warning(t('sourceState.unmappedToast'))
        return
      }
      const isPage = locator.unit === 'page'
      const resolved = isPage ? { block: locator.block, precision: 'exact' as const } : resolveLocator(locator, chapter.content)
      if (resolved.precision === 'chapter') toast.info(t('sourceState.chapterOnly'))
      setNotice(null)
      openChapter(chapter)
      setJumpTarget({
        nonce: ++nonce.current,
        chapterId: chapter.id,
        kind: isPage ? 'page' : 'block',
        resolved,
        locator,
        blockCount: isPage ? 0 : splitBlocks(chapter.content).length,
      })
    },
    [mappings, sources, openChapter, t]
  )

  const readChapter = useCallback(
    (resultId: string) => {
      const job: Pending = { type: 'read', resultId }
      if (gate(job)) run(job)
    },
    [gate, run]
  )

  const jumpToSource = useCallback(
    (locator: SourceLocator): boolean => {
      const job: Pending = { type: 'jump', locator }
      // 返回值：false = 被三态闸门拦下（加载中已排队 / 不可用），没有立即跳转；原文书内链接据此决定要不要记返回栈
      if (!gate(job)) return false
      run(job)
      return true
    },
    [gate, run]
  )

  /*
   * 换书时丢掉排队的请求：排队的是「上一本书的 cloud-N」，下一本书就绪时按同一个 id 会打开另一本书的同序号章。
   * 书身份取结果章的 id + 标题序列（换书必变，同一本书流式追加结果时只在加载外发生，不影响排队）。
   * 必须声明在下面「就绪后执行排队请求」之前：同一次提交里先清再执行。
   */
  const bookSig = useMemo(() => results.map((r) => `${r.id}\u0001${r.title}`).join('\u0002'), [results])
  const lastSig = useRef(bookSig)
  useEffect(() => {
    if (lastSig.current === bookSig) return
    lastSig.current = bookSig
    pending.current = null
    setNotice(null)
  }, [bookSig])

  // 加载完成后执行排队的请求；加载失败则改为说明原因
  useEffect(() => {
    const job = pending.current
    if (!job) return
    if (sourceState.status === 'ready') {
      pending.current = null
      run(job)
    } else if (sourceState.status === 'unavailable') {
      pending.current = null
      setNotice('unavailable')
      toast.error(t('sourceState.unavailableToast', { reason: reasonText() }))
    }
  }, [sourceState, run, t, reasonText])

  return { mappings, notice, jumpTarget, requestNonce, readChapter, jumpToSource }
}
