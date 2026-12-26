/**
 * 总结溯源在工作台里的装配：空闲时逐章计算（缓存优先）、正文插件、章节卡上的核验计数、
 * 「看原文」点击代理、从原文反查总结。
 *
 * 退化：原文不是 ready、处理还在进行、或某章没有映射到原文章时，该章没有任何入口与核验结果——
 * 计算结果只在 ready 时产生，原因说明沿用原文页签的三态面板。
 * 性能约束同 `useWorkspaceLinking`：插件数组按章缓存、引用稳定，不依赖当前阅读章。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { RemarkPlugins } from '@/components/MarkdownCard'
import type { Chapter } from '@/types/book'
import type { ChapterData, PdfChapterData } from '@/types/chapter'
import type { SourceState } from '@/services/source/availability'
import { flashElement } from '@/services/source/jumpDom'
import type { SourceLocator } from '@/services/source/locator'
import { mappingFor, type SourceMapping } from '@/services/source/mapping'
import { TRACE_FIND_EVENT, type TraceFindDetail } from '@/services/traceback/events'
import { emphasisLocator, paraLocator, traceLinkOptions } from '@/services/traceback/links'
import { useReadingFocusStore } from '@/stores/readingFocus'
import { revealReadingTarget } from './readingAnchor'
import { bindReadingFollow, reliableLocator, uniqueBlock, uniqueMapping, uniqueUnit, visibleSource, visibleSummary } from './readingFollow'
import { remarkTraceLink, TRACE_CHAPTER_ATTR, TRACE_EM_ATTR, TRACE_LINK_ATTR } from '@/services/traceback/remarkTraceLink'
import { idle, loadOrCompute, traceKey, type ChapterTrace, type TraceSource } from '@/services/traceback/traceStore'
import { entityVariants, type VerifyItem } from '@/services/traceback/verify'
import { isUsableText } from '@/utils/resultStatus'
import { UnverifiedNote } from '@/components/traceback/UnverifiedNote'

/** App 侧提供的原文能力（来自 useSourceReader / useBookProcessing） */
export interface TraceSourceProps {
  sourceState: SourceState
  sources: readonly ChapterData[] | null | undefined
  mappings: readonly SourceMapping[]
  jumpToSource: (locator: SourceLocator) => void
  readChapter: (resultId: string) => void
}

export interface ChapterExtras {
  remarkPlugins?: RemarkPlugins
  remarkPluginsFor?: (chapterId: string) => RemarkPlugins | undefined
  renderStrip?: (chapterId: string) => ReactNode
}

interface Params {
  chapters: readonly Chapter[]
  processing: boolean
  bodyEl: HTMLElement | null
  expandChapter: (chapterId: string) => void
  trace?: TraceSourceProps
  base?: ChapterExtras
}

interface Entry {
  key: string
  trace: ChapterTrace
}

/** 每攒够几章刷新一次界面：50 章的书不至于重渲染 50 次 */
const FLUSH_EVERY = 4
/** 展开章节后等段落渲染出来的最多帧数 */
const MAX_WAIT_FRAMES = 30

const toTraceSource = (s: ChapterData): TraceSource => {
  const pdf = s as PdfChapterData
  return { content: s.content, startPage: pdf.startPage, endPage: pdf.endPage }
}

export function useSummaryTraceback({ chapters, processing, bodyEl, expandChapter, trace, base }: Params): ChapterExtras | undefined {
  const { t } = useTranslation()
  const [entries, setEntries] = useState<ReadonlyMap<string, Entry>>(() => new Map())
  const ready = trace?.sourceState.status === 'ready'
  const sources = trace?.sources
  const mappings = trace?.mappings

  /* ---------- 计算：空闲时逐章，缓存优先 ---------- */
  useEffect(() => {
    if (!ready || processing || !sources?.length || !mappings) {
      setEntries((prev) => (prev.size ? new Map() : prev))
      return
    }
    const byId = new Map(sources.map((s) => [s.id, s]))
    const jobs = chapters.flatMap((c) => {
      const sourceId = mappingFor(mappings, c.id).sourceId
      const src = sourceId ? byId.get(sourceId) : undefined
      if (!src || !isUsableText(c.summary)) return []
      const ts = toTraceSource(src)
      const entities = entityVariants(c.meta)
      return [{ id: c.id, summary: c.summary, src: ts, entities, key: traceKey(c.summary, ts, entities) }]
    })
    const wanted = new Map(jobs.map((j) => [j.id, j.key]))
    // 失效的（章节被删、总结或原文变了）先拿掉，未变的保留，避免重新计算期间入口闪烁
    setEntries((prev) => new Map([...prev].filter(([id, e]) => wanted.get(id) === e.key)))
    let cancelled = false
    void (async () => {
      let pending = new Map<string, Entry>()
      const flush = () => {
        if (!pending.size) return
        const batch = pending
        pending = new Map()
        setEntries((prev) => new Map([...prev, ...batch]))
      }
      for (const job of jobs) {
        await idle()
        if (cancelled) return
        const trace = await loadOrCompute(job.summary, job.src, job.entities)
        if (cancelled) return
        pending.set(job.id, { key: job.key, trace })
        if (pending.size >= FLUSH_EVERY) flush()
      }
      flush()
    })()
    return () => {
      cancelled = true
    }
  }, [ready, processing, sources, mappings, chapters])

  /* ---------- 跳转 ---------- */
  const latest = useRef({ entries, trace, bodyEl, expandChapter, t })
  latest.current = { entries, trace, bodyEl, expandChapter, t }

  const sourceOf = useCallback((resultId: string) => {
    const { trace: tp } = latest.current
    if (!tp) return null
    const sourceId = mappingFor(tp.mappings, resultId).sourceId
    const src = sourceId ? tp.sources?.find((s) => s.id === sourceId) : undefined
    return src ? { sourceId: src.id, src: toTraceSource(src) } : null
  }, [])

  /** 展开章节，等段落渲染出来后滚过去并短暂高亮 */
  const jump = useRef(0)
  useEffect(() => () => { jump.current++ }, [bodyEl, chapters, sources, mappings])
  const scrollToUnit = useCallback((resultId: string, unit: number, automatic = false) => {
    const { bodyEl: root, expandChapter: expand } = latest.current
    if (!root) return
    const current = ++jump.current
    expand(resultId)
    const selector = `[id="chapter-summary-${resultId.replace(/"/g, '\\"')}"] [data-trace-unit="${unit}"]`
    let frames = 0
    const tick = () => {
      if (current !== jump.current || (automatic && !useReadingFocusStore.getState().followSource)) return
      const els = root.querySelectorAll<HTMLElement>(selector)
      if (els.length > 1) return
      const el = els[0]
      if (el) {
        revealReadingTarget(el, !automatic)
        el.scrollIntoView?.({ block: 'center' })
        flashElement(el)
        return
      }
      if (++frames < MAX_WAIT_FRAMES) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, [])

  // 「看原文」与斜体回链：在正文容器上统一代理（按钮是 markdown 渲染出来的，没法逐个绑回调）
  useEffect(() => {
    if (!bodyEl) return
    const activate = (target: EventTarget | null): boolean => {
      const el = (target as Element | null)?.closest?.(`[${TRACE_LINK_ATTR}],[${TRACE_EM_ATTR}]`)
      const { entries: map, trace: tp } = latest.current
      const resultId = el?.getAttribute(TRACE_CHAPTER_ATTR)
      const entry = resultId ? map.get(resultId) : undefined
      const found = resultId ? sourceOf(resultId) : null
      if (!el || !tp || !entry || !found) return false
      const link = el.getAttribute(TRACE_LINK_ATTR)
      const locator =
        link !== null
          ? paraLocator(found.sourceId, found.src, entry.trace, Number(link))
          : emphasisLocator(found.sourceId, entry.trace, Number(el.getAttribute(TRACE_EM_ATTR)))
      if (!locator) return false
      tp.jumpToSource(locator)
      return true
    }
    const onClick = (e: MouseEvent) => {
      if (activate(e.target)) e.preventDefault()
    }
    // 斜体是 role=link 的 <em>：回车触发（按钮自带回车）
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !(e.target as Element | null)?.closest?.(`[${TRACE_EM_ATTR}]`)) return
      if (activate(e.target)) e.preventDefault()
    }
    bodyEl.addEventListener('click', onClick)
    bodyEl.addEventListener('keydown', onKey)
    return () => {
      bodyEl.removeEventListener('click', onClick)
      bodyEl.removeEventListener('keydown', onKey)
    }
  }, [bodyEl, sourceOf])

  const manual = useCallback(() => {
    toast.info(latest.current.t('readingFocus.manual', '无法唯一定位，请手动选择对应段落。'), { id: 'reading-follow' })
  }, [])

  // 手动反查和自动跟随共用唯一性检查，不能默认取重复引文的第一处。
  const reverse = useCallback((sourceId: string, target: string | number, automatic: boolean) => {
    const { entries: map, trace: tp, t: tr } = latest.current
    if (!tp || tp.sourceState.status !== 'ready') return
    const mapping = uniqueMapping(tp.mappings, sourceId, true)
    if (!mapping) return manual()
    const entry = map.get(mapping.resultId)
    const found = sourceOf(mapping.resultId)
    if (!entry || !found) return toast.info(tr('traceback.reverse.pending'))
    const block = typeof target === 'number' ? (entry.trace.unit === 'page' ? target : -1) : uniqueBlock(found.src, target)
    if (!Number.isInteger(block) || block < 0 || block >= entry.trace.blockCount) return manual()
    const unit = uniqueUnit(entry.trace, block)
    if (unit !== null) return scrollToUnit(mapping.resultId, unit, automatic)
    if (automatic || entry.trace.paras.some(p => p.window && p.window[0] <= block && block <= p.window[1])) return manual()
    toast.info(tr('traceback.reverse.none'))
  }, [manual, scrollToUnit, sourceOf])

  useEffect(() => {
    const onFind = (e: Event) => {
      const { sourceChapterId, text } = (e as CustomEvent<TraceFindDetail>).detail
      reverse(sourceChapterId, text, false)
    }
    window.addEventListener(TRACE_FIND_EVENT, onFind)
    return () => window.removeEventListener(TRACE_FIND_EVENT, onFind)
  }, [reverse])

  const follow = useReadingFocusStore(s => s.followSource)
  useEffect(() => {
    if (!follow || !bodyEl || processing || !ready) return
    return bindReadingFollow(bodyEl, viewport => {
      if (viewport !== bodyEl) {
        const { readingSource, readingPage } = viewport.dataset
        const target = readingPage === undefined ? visibleSource(viewport) : Number(readingPage)
        if (target != null && readingSource) reverse(readingSource, target, true)
        else manual()
        return
      }
      const { entries: map, trace: tp } = latest.current
      const target = visibleSummary(viewport)
      const id = target?.dataset.traceChapter
      if (!target || !id || !tp || !uniqueMapping(tp.mappings, id, false)) return manual()
      const entry = map.get(id)
      const found = sourceOf(id)
      const locator = entry && found && reliableLocator(found.sourceId, found.src, entry.trace, Number(target.dataset.traceUnit))
      if (!locator) return manual()
      tp.jumpToSource(locator)
    })
  }, [bodyEl, follow, processing, ready, manual, reverse, sourceOf])

  /* ---------- 正文插件与章节卡 ---------- */
  const pluginCache = useRef(new Map<string, { baseP: RemarkPlugins | undefined; trace: ChapterTrace; plugins: RemarkPlugins }>())

  return useMemo(() => {
    if (!entries.size) return base
    const remarkPluginsFor = (id: string): RemarkPlugins | undefined => {
      const baseP = base?.remarkPluginsFor ? base.remarkPluginsFor(id) : base?.remarkPlugins
      const entry = entries.get(id)
      if (!entry) return baseP
      const hit = pluginCache.current.get(id)
      if (hit && hit.baseP === baseP && hit.trace === entry.trace) return hit.plugins
      // 放在插件链最后：笔记划线、实体标注先完成，入口不影响它们的定位
      const plugins = [...(baseP ?? []), [remarkTraceLink, traceLinkOptions(id, entry.trace)]] as RemarkPlugins
      pluginCache.current.set(id, { baseP, trace: entry.trace, plugins })
      return plugins
    }
    const onJump = (resultId: string) => (item: VerifyItem) => {
      scrollToUnit(resultId, item.unit)
      latest.current.trace?.readChapter(resultId)
    }
    const renderStrip = (id: string): ReactNode => {
      const missing = entries.get(id)?.trace.items.filter((i) => !i.found) ?? []
      const strip = base?.renderStrip?.(id)
      if (!missing.length) return strip
      return (
        <>
          <UnverifiedNote items={missing} onJump={onJump(id)} />
          {strip}
        </>
      )
    }
    return { remarkPlugins: base?.remarkPlugins, remarkPluginsFor, renderStrip }
  }, [entries, base, scrollToUnit])
}
