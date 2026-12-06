/**
 * 本书原文索引（`book-text-index`）在界面里的生命周期：跟随原文三态。
 * - 就绪：读已存的章、只为变了的章在 Worker 里构建，逐章更新进度；构建中即可查询已完成的章
 * - 加载中：只读本机已存索引（「待校验」，只能给块定位，不能给片段）
 * - 不可用：无索引，不发生任何构建
 * 换书 / 原文变了即取消上一轮（终止 Worker、不写回）。只在本机计算，不调用模型。
 */
import { useEffect, useState } from 'react'
import type { SourceState } from '@/services/source/availability'
import { createBookIndex, type BookIndex } from '@/services/textIndex/query'
import { statusFromProgress, statusWithoutSource, TEXT_INDEX_NONE, type TextIndexStatus } from '@/services/textIndex/status'
import { createChapterBuilder, loadPersistedBook, syncBookIndex, type IndexableChapter } from '@/services/textIndex/sync'
import { logger } from '@/lib/logger'

export interface BookTextIndexState {
  status: TextIndexStatus
  index: BookIndex | null
}

const NONE: BookTextIndexState = { status: TEXT_INDEX_NONE, index: null }

export function useBookTextIndex(
  bookKey: string,
  sourceState: SourceState | undefined,
  sources: readonly IndexableChapter[] | null | undefined
): BookTextIndexState {
  const [state, setState] = useState<BookTextIndexState>(NONE)
  const status = sourceState?.status
  const ready = status === 'ready' && !!sources?.length

  useEffect(() => {
    let cancelled = false
    if (ready && sources) {
      const book = createBookIndex(sources.length)
      const builder = createChapterBuilder()
      setState({ status: statusFromProgress(0, sources.length), index: book })
      void syncBookIndex({
        bookKey,
        chapters: sources,
        book,
        build: builder.build,
        isCancelled: () => cancelled,
        onProgress: (done, total) => {
          if (!cancelled) setState({ status: statusFromProgress(done, total), index: book })
        },
      })
        .catch((e) => {
          if (!cancelled) logger.warn('[textIndex] 原文索引构建失败', e)
        })
        .finally(() => builder.dispose())
      return () => {
        cancelled = true
        builder.dispose()
      }
    }
    if (status === 'loading') {
      setState(NONE)
      void loadPersistedBook(bookKey)
        .catch(() => null)
        .then((book) => {
          if (!cancelled) setState({ status: statusWithoutSource({ status: 'loading' }, !!book), index: book })
        })
      return () => {
        cancelled = true
      }
    }
    setState(NONE)
    return undefined
  }, [bookKey, ready, status, sources])

  return state
}
