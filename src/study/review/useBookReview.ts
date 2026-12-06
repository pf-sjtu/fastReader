import { useEffect, useMemo } from 'react'
import { bookKeyOfNotesKey, useNotesStore } from '@/notes/notesStore'
import { webdavTargetKey } from '@/services/webdavProxyUtils'
import { useConfigStore } from '@/stores/configStore'
import { useStudyStore } from '../studyStore'
import { useReviewStore } from './reviewStore'

export function useReviewSources(bookKey: string) {
  const study = useStudyStore((s) => s.artifactBookKey === bookKey && s.sync !== 'syncing' ? s.data : undefined)
  const notes = useNotesStore((s) => s.bookKey && bookKeyOfNotesKey(s.bookKey) === bookKey ? s.allNotes : undefined)
  return useMemo(() => ({ kit: study?.kit, quiz: study?.quiz, answers: study?.answers, notes }), [study, notes])
}

/** 绑定在工作台而非速读页签，自测及笔记页签也能触发增补。 */
export function useBookReview(bookKey: string, enabled: boolean) {
  const sources = useReviewSources(bookKey)
  const target = useConfigStore((s) => (s.webdavConfig.enabled ? webdavTargetKey(s.webdavConfig) : ''))
  const state = useReviewStore((s) => s.bookKey === bookKey && !s.loading ? s.cards : null)
  useEffect(() => {
    if (!enabled) return
    void useReviewStore.getState().bind(bookKey)
    return () => { void useReviewStore.getState().bind(null) }
  }, [bookKey, enabled, target])
  useEffect(() => {
    if (enabled && state) useReviewStore.getState().reconcile(sources)
  }, [enabled, state, sources])
}
