import { useCallback, useEffect, useMemo, type Dispatch, type SetStateAction } from 'react'
import type { TFunction } from 'i18next'
import { registerScrollContainer } from '@/utils/scrollTo'
import { useChapterScrollSpy } from '@/hooks/useChapterScrollSpy'
import { useBookTextIndex } from '@/hooks/useBookTextIndex'
import { applyDepth } from '@/study/depth'
import { studyKeyOf } from '@/study/persistence'
import { useStudyStore } from '@/study/studyStore'
import { StudyConsent } from '@/components/study/StudyConsent'
import { useConfigStore } from '@/stores/configStore'
import { webdavTargetKey } from '@/services/webdavProxyUtils'
import { useBookReview } from '@/study/review/useBookReview'
import { useWorkspaceLinking } from './useWorkspaceLinking'
import { useSummaryTraceback } from './useSummaryTraceback'
import { ChapterRegenSlot } from '@/components/regeneration/ChapterRegenSlot'
import { staleSteps } from '@/services/regeneration/fingerprint'
import { useLibraryStore } from '@/services/library/libraryStore'
import { bookKeyOf } from '@/services/artifacts'
import { mergeAliasedEntities } from '@/charts/linking/entityMerge'
import { useCrossBookJump } from './useCrossBookJump'
import type { ReaderWorkspaceProps } from './ReaderWorkspace'

interface Options extends Pick<ReaderWorkspaceProps,
  | 'bookSummary'
  | 'processing'
  | 'skipAutoStudy'
  | 'trace'
  | 'currentViewingChapter'
  | 'onViewingChapterChange'
  | 'onNavigateChapter'
  | 'onChapterExpandChange'
  | 'indexedJump'
  | 'onIndexedJumpDone'
  | 'regen'
> {
  t: TFunction
  bodyEl: HTMLElement | null
  setShowTop: Dispatch<SetStateAction<boolean>>
  setNavOpen: Dispatch<SetStateAction<boolean>>
  chapterIds: string[]
}

export function useWorkspaceContent({
  t, bookSummary, processing, skipAutoStudy, trace, bodyEl, chapterIds,
  currentViewingChapter, onViewingChapterChange, setShowTop, onNavigateChapter,
  setNavOpen, onChapterExpandChange, indexedJump, onIndexedJumpDone, regen,
}: Options) {
  // 学习数据按书的内容指纹绑定；处理中章节还在变，等结果稳定再绑定
  const studyKey = studyKeyOf(bookSummary)
  const bookKey = bookKeyOf(bookSummary)
  const studyTarget = useConfigStore(s => s.webdavConfig.enabled ? webdavTargetKey(s.webdavConfig) : '')
  // 原文块词法索引（问书检索原文；书内 / 跨书搜索复用）：跟随原文三态，只在本机构建
  const textIndex = useBookTextIndex(bookKey, trace?.sourceState, trace?.sources)
  const studyAuto = useStudyStore((s) => s.auto)
  useEffect(() => {
    if (processing) return
    // 切书、恢复只读、关闭开关或离开工作台，都要让旧回调和后续批次失效。
    const scope = new AbortController()
    const { bind, autoGenerate } = useStudyStore.getState()
    void bind(bookSummary).then(() => {
      if (!scope.signal.aborted && studyAuto && !skipAutoStudy) return autoGenerate(bookSummary, { signal: scope.signal })
    })
    // 顺手把这本书「当前各章总结指纹」记进书库索引：书库索引本身不存章节总结，
    // 而「清理过时产物」要靠它判断信封里的速读 / 自测是不是按旧总结生成的
    useLibraryStore.getState().touchStudyFp(bookKey, studyKey)
    return () => scope.abort()
    // 书身份与内容指纹相同时，工作台重绘不打断在途生成。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey, studyKey, studyTarget, processing, studyAuto, skipAutoStudy])
  useBookReview(bookKey, !processing)
  const kit = useStudyStore((s) => s.artifactBookKey === bookKey && s.bookKey === studyKey ? s.data.kit : null)
  const depth = useStudyStore((s) => s.depth)
  // 阅读深度只改"显示用"的章节总结；实体索引/缓存/导出仍用全文
  const displaySummary = useMemo(
    () => (depth === 'full' || !kit ? bookSummary : { ...bookSummary, chapters: applyDepth(bookSummary.chapters, kit, depth, { terms: t('study.depth.terms') }) }),
    [bookSummary, kit, depth, t]
  )
  const viewingIndex = chapterIds.indexOf(currentViewingChapter) + 1

  // 正文栏 = 滚动容器：登记给命令式跳转，显式传给 spy
  useEffect(() => {
    registerScrollContainer(bodyEl)
    return () => registerScrollContainer(null, bodyEl)
  }, [bodyEl])

  const { lock: lockScrollSpy } = useChapterScrollSpy({
    chapterIds,
    enabled: true,
    container: bodyEl,
    onChapterChange: onViewingChapterChange,
  })

  useEffect(() => {
    if (!bodyEl) return
    const onScroll = () => setShowTop(bodyEl.scrollTop > 300)
    bodyEl.addEventListener('scroll', onScroll, { passive: true })
    return () => bodyEl.removeEventListener('scroll', onScroll)
  }, [bodyEl, setShowTop])

  const handleNavClick = useCallback(
    (chapterId: string) => {
      lockScrollSpy()
      onNavigateChapter(chapterId)
      setNavOpen(false)
    },
    [lockScrollSpy, onNavigateChapter, setNavOpen]
  )
  const expandChapter = useCallback((id: string) => onChapterExpandChange(id, true), [onChapterExpandChange])
  const showIndexedChapter = useCallback((id: string) => {
    lockScrollSpy()
    expandChapter(id)
    onViewingChapterChange(id)
  }, [expandChapter, lockScrollSpy, onViewingChapterChange])
  useCrossBookJump({ target: indexedJump, book: bookSummary, container: bodyEl, showChapter: showIndexedChapter, trace, onDone: onIndexedJumpDone })

  // 联动：实体表、正文标注、章节条、图表入参、悬浮卡片、跳转历史
  // 同一实体被图表拆成两个节点（KKR / Kohlberg Kravis Roberts）时按各章旁路合并后再给图表和联动用
  const mergedCharts = useMemo(() => mergeAliasedEntities(bookSummary.charts, bookSummary.chapters.map((c) => c.meta)), [bookSummary.charts, bookSummary.chapters])
  const linkSummary = useMemo(() => (mergedCharts === bookSummary.charts ? bookSummary : { ...bookSummary, charts: mergedCharts }), [bookSummary, mergedCharts])
  const linking = useWorkspaceLinking({
    bookSummary: linkSummary,
    processing,
    bodyEl,
    currentChapterId: currentViewingChapter,
    navigateChapter: handleNavClick,
    expandChapter,
  })
  const link = {
    ...linking,
    floating: <>{linking.floating}{!processing && !skipAutoStudy && (
      <StudyConsent key={JSON.stringify([bookKey, studyKey, studyTarget])} book={bookSummary} fp={studyKey} />
    )}</>,
  }
  // 总结溯源：在联动插件之后追加「看原文」入口与章节卡上的核验计数
  const chapterExtras = useSummaryTraceback({
    chapters: bookSummary.chapters,
    processing,
    bodyEl,
    expandChapter,
    trace,
    base: link.chapterExtras,
  })
  // 章节卡上追加「重新生成本章 / 对比上一版」：入口经 context 取状态，扩展对象保持稳定
  const hasRegen = !!regen
  const regenExtras = useMemo(
    () =>
      hasRegen
        ? { ...chapterExtras, renderStrip: (id: string) => <>{chapterExtras?.renderStrip?.(id)}<ChapterRegenSlot chapterId={id} /></> }
        : chapterExtras,
    [chapterExtras, hasRegen]
  )
  const regenCtx = useMemo(() => (regen ? { regen, chapters: bookSummary.chapters, processing } : null), [regen, bookSummary.chapters, processing])
  // 书级产物是否「基于旧版章节」（按原始总结算，不按阅读深度裁过的显示版）
  const stale = useMemo(() => staleSteps(bookSummary), [bookSummary])

  return { textIndex, displaySummary, viewingIndex, handleNavClick, expandChapter, showIndexedChapter, mergedCharts, link, regenExtras, regenCtx, stale }
}
