import { useEffect, useRef } from 'react'
import { pushSelectionDrawer } from '@/hooks/useDrawerHistory'
import { useReadingFocusStore } from '@/stores/readingFocus'
import { SELECTION_ASK_EVENT, type SelectionAskDetail } from '@/study/selectionAskEvents'
import type { TraceSourceProps } from './useSummaryTraceback'
import { SOURCE_VIEWPORT_EVENT } from '@/services/traceback/events'

/** 只将一次性标识放进 history。文字、页号和滚动位置不进入地址、历史或持久化偏好。 */
export function useSourceReturn(compact: boolean, book: string, trace?: TraceSourceProps, sourceKey?: string) {
  const latest = useRef(trace)
  latest.current = trace
  useEffect(() => {
    if (!compact) return
    let saved: { ticket: string; chapter: string; top?: number; page?: number } | undefined
    let restoring = false
    const capture = (event: Event) => {
      const d = (event as CustomEvent<SelectionAskDetail>).detail
      if (d?.origin !== 'source' || !d.text.trim()) return
      const viewport = Array.from(document.querySelectorAll<HTMLElement>('[data-reading-source]'))
        .find(el => el.dataset.readingSource === d.chapterId)
      const ticket = pushSelectionDrawer()
      if (ticket) saved = { ticket, chapter: d.chapterId, top: viewport?.scrollTop, page: d.pageIndex }
    }
    const back = () => {
      restoring = false
      if (!saved || history.state?.sourceReturn !== saved.ticket) return
      if (history.state.drawer === 'companion') useReadingFocusStore.getState().setCompanionTab('source')
      restoring = true
      if (saved.page !== undefined && latest.current?.sourceState.status === 'ready') {
        latest.current.jumpToSource({ chapter: saved.chapter, unit: 'page', block: saved.page, quote: '', prefix: '', suffix: '' })
      }
    }
    const restore = (event: Event) => {
      const viewport = (event as CustomEvent<HTMLElement>).detail
      if (!restoring || !saved || history.state?.sourceReturn !== saved.ticket ||
          saved.top === undefined || viewport.dataset.readingSource !== saved.chapter) return
      if (saved.page !== undefined && Number(viewport.dataset.readingPage) !== saved.page) return
      viewport.scrollTop = saved.top
      restoring = false
      event.preventDefault() // 用户已拖动，旧的 jumpTarget 不应再次抢走落点
    }
    window.addEventListener(SELECTION_ASK_EVENT, capture, true)
    window.addEventListener('popstate', back)
    window.addEventListener(SOURCE_VIEWPORT_EVENT, restore)
    return () => {
      window.removeEventListener(SELECTION_ASK_EVENT, capture, true)
      window.removeEventListener('popstate', back)
      window.removeEventListener(SOURCE_VIEWPORT_EVENT, restore)
    }
  }, [compact, book, sourceKey])
}
