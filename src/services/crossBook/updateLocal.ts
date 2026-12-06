import type { Note } from '@/notes/notes'
import { artifactPath } from '@/services/artifacts/envelope'
import { cloudCacheService } from '@/services/cloudCacheService'
import { libraryScopeOf } from '@/services/library/libraryIO'
import { useConfigStore } from '@/stores/configStore'
import type { BookSummary } from '@/types/book'
import { logger } from '@/lib/logger'
import { fingerprintBook, indexNotes, recordFromSummary } from './record'
import { changeBook, changeNotes } from './store'

export function currentIndexScope() {
  const config = useConfigStore.getState().webdavConfig
  return config?.enabled ? libraryScopeOf(config) : null
}

export async function updateIndexedSummary(fileName: string, summary: BookSummary, scope = currentIndexScope()) {
  if (!scope || typeof indexedDB === 'undefined') return
  const id = cloudCacheService.getCacheFileName(fileName)
  const row = recordFromSummary(id, fileName, summary)
  if (!row) return
  const book = fingerprintBook(row)
  try {
    await changeBook(scope.scopeKey, id, (before) =>
      before?.contentHash === book.contentHash && before.fileName === book.fileName
        ? undefined
        : { ...book, mdVersion: before?.mdVersion, metaVersion: before?.metaVersion, sidecar: before?.sidecar })
  } catch (error) {
    logger.warn('[crossBook] 更新本机摘要索引失败', error)
  }
}

export async function updateIndexedNotes(bookKey: string, notes: readonly Note[], scope = currentIndexScope()) {
  if (!scope || typeof indexedDB === 'undefined') return
  const id = artifactPath(scope.syncPath, bookKey, 'notes')
  const title = bookKey.slice(0, Math.max(0, bookKey.lastIndexOf('|'))) || bookKey
  const visible = indexNotes(notes)
  try {
    await changeNotes(scope.scopeKey, id, (before) => JSON.stringify(before?.notes) === JSON.stringify(visible)
      ? undefined : { id, bookKey, title, notes: visible, version: before?.version })
  } catch (error) {
    logger.warn('[crossBook] 更新本机笔记索引失败', error)
  }
}
