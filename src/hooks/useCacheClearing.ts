import { useCallback, type Dispatch, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { confirmAction } from '@/lib/confirmAction'
import { logger } from '@/lib/logger'
import { cacheService } from '@/services/cacheService'
import { entryPrefix, legacyBookIdsOf } from '@/services/pipeline/cacheKeys'
import { clearBookEntries, clearChapterEntries, clearKindEntries } from '@/services/pipeline/persistence'
import { resolveSourceChapters } from '@/services/source/mapping'
import type { BookMindMap, BookSummary } from '@/types/book'
import { clearChapterResult } from '@/utils/chapterResults'
import type { GenerationCounter } from '@/utils/runGuard'
import type { useBookFile } from './useBookFile'
import type { ChapterRegeneration } from './useChapterRegeneration'

async function chapterCount(id: string) {
  const prefixes = [id, ...legacyBookIdsOf(id)].flatMap(key => [entryPrefix(key, 'summary'), entryPrefix(key, 'mindmap')])
  const slots = new Set<string>()
  for (const key of await cacheService.storedKeys()) {
    const prefix = prefixes.find(p => key.startsWith(p))
    if (prefix) slots.add(key.slice(prefix.length).split(':')[0])
  }
  return slots.size
}

interface Options {
  book: ReturnType<typeof useBookFile>
  generationRef: { current: GenerationCounter }
  regen: ChapterRegeneration
  bookSummary: BookSummary | null
  bookMindMap: BookMindMap | null
  setBookSummary: Dispatch<SetStateAction<BookSummary | null>>
  setBookMindMap: Dispatch<SetStateAction<BookMindMap | null>>
}

export function useCacheClearing({ book, generationRef, regen, bookSummary, bookMindMap, setBookSummary, setBookMindMap }: Options) {
  const { t } = useTranslation()
  const { file, getBookId, cloud, cloudCacheKeyRef, setCloud, extractedChapters, setSelectedChapters } = book
  const { unpin, info } = regen
  const clear = useCallback(async (type: string, chapterId?: string) => {
    const generation = generationRef.current.current
    const current = () => generationRef.current.isCurrent(generation)
    const names = [file?.name, cloudCacheKeyRef.current, cloud.metadata?.fileName]
    const cloudHint = cloud.content && !cloud.statusUnknown
      ? t(cloud.isPartial ? 'actions.partial' : 'actions.cloud') : t('actions.unknown')
    const ask = async (action: string, detail: string) => current() && await confirmAction({
      title: action, action, description: [detail, t('actions.cost'), cloudHint].join('\n'),
    }) && current()
    try {
      if (type === 'selected_chapters') {
        setSelectedChapters(new Set())
        toast.success(t('cache.specificCleared'))
        return
      }
      const id = await getBookId()
      if (!current()) return
      if (file && !id) throw new Error('无法识别缓存所属书籍')
      if (type === 'book') {
        if (!file || !id) return
        const count = await chapterCount(id)
        if (!await ask(t('actions.book'), t('actions.bookDetail', { name: file.name, count }))) return
        await clearBookEntries(id, names)
        if (!current()) return
        setBookSummary(null)
        setBookMindMap(null)
        toast.success(t('cache.bookCleared'))
        return
      }
      if (type === 'summary' || type === 'mindmap') {
        const chapters = (type === 'summary' ? bookSummary : bookMindMap)?.chapters ?? []
        const chapter = chapters.find(ch => ch.id === chapterId)
        if (!chapter || !chapterId) return
        const source = resolveSourceChapters(chapters, extractedChapters ?? []).find(m => m.resultId === chapterId)
        const slot = source?.sourceId ?? chapterId
        const pinned = type === 'summary' && !!info(chapterId).revision
        const detail = t('actions.chapterDetail', { name: chapter.title, kind: t(`actions.${type}`) })
        if (!await ask(t('actions.chapter'), detail + t(pinned ? 'actions.pin' : 'actions.noPin'))) return
        await clearChapterEntries(id, type, slot)
        if (pinned) await unpin(chapterId)
        if (!current()) return
        if (type === 'summary') setBookSummary(p => p && clearChapterResult(p, chapterId, type))
        else setBookMindMap(p => p && clearChapterResult(p, chapterId, type))
        toast.success(t('cache.chapterCleared'))
        return
      }
      const kind = type === 'merged_mindmap' ? 'combined_mindmap' : type
      if (kind !== 'connections' && kind !== 'overall_summary' && kind !== 'key_charts' && kind !== 'combined_mindmap') return
      const label = t(`actions.${kind}`)
      if (!await ask(t('actions.specific', { kind: label }), t('actions.specificDetail', { kind: label }))) return
      await clearKindEntries(id, kind, names)
      if (!current()) return
      if (kind === 'connections') setBookSummary(p => p && { ...p, connections: '' })
      else if (kind === 'overall_summary') setBookSummary(p => p && { ...p, overallSummary: '' })
      else if (kind === 'key_charts') {
        setBookSummary(p => p && { ...p, charts: null, chartsError: null })
        setCloud(prev => ({ ...prev, chartsJson: null, chartsFileFound: false }))
      } else setBookMindMap(p => p && { ...p, combinedMindMap: null })
      toast.success(t('cache.specificCleared'))
    } catch (error) {
      logger.warn('[cache] 清除本地缓存失败', error)
      if (current()) toast.error(t('actions.failed'))
    }
  }, [generationRef, file, getBookId, cloud, cloudCacheKeyRef, extractedChapters, unpin, info, bookSummary, bookMindMap,
    setCloud, setSelectedChapters, setBookSummary, setBookMindMap, t])

  return {
    clearBookCache: useCallback(() => clear('book'), [clear]),
    clearChapterCache: useCallback((id: string) => clear('summary', id), [clear]),
    clearChapterMindMapCache: useCallback((id: string) => clear('mindmap', id), [clear]),
    clearSpecificCache: useCallback((type: string) => clear(type), [clear]),
  }
}
