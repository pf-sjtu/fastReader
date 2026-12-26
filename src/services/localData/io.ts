import { notesFileOf, visibleNotes } from '@/notes/notes'
import { useNotesStore } from '@/notes/notesStore'
import { restoreCollections, useCollectionsStore } from '@/stores/collections'
import { useConfigStore } from '@/stores/configStore'
import { emptyStudyData, isStudyStale, staleParts, type StudyData } from '@/study/persistence'
import { scopedStorageKey, useReviewStore } from '@/study/review/reviewStore'
import { useStudyStore } from '@/study/studyStore'
import { artifactTarget } from '../artifacts'
import { sha256Hex } from '../pipeline/cacheKeys'
import { deepEqual } from '../shared/mergeThreeWay'
import { destination, includeCloud } from './cloud'
import { readLocal } from './local'
import { type Backup, type Part } from './format'
import { type RestoreIO, type Snapshot } from './restore'
import { openStore, protectedWrite, type Database } from './storage'
import { acknowledge, useLocalDataStatus } from './status'

type Local = Awaited<ReturnType<typeof readLocal>>
interface Source {
  local: Local
  target: string
  enabled: boolean
  editIds: string[]
}
const sources = new WeakMap<Snapshot, Source>()

function unchanged(source: Source) {
  return source.target === artifactTarget() && source.enabled === useConfigStore.getState().webdavConfig.enabled &&
    [...useLocalDataStatus.getState().edits.values()].every(edit => source.editIds.includes(edit.id))
}

async function read(backup: Backup, fresh: boolean): Promise<Snapshot> {
  const target = artifactTarget()
  const enabled = useConfigStore.getState().webdavConfig.enabled
  const editIds = [...useLocalDataStatus.getState().edits.values()].map(edit => edit.id)
  const local = await readLocal(target)
  const data = structuredClone(local.data)
  const versions = await includeCloud(data, backup, fresh, target)
  const source = { local, target, enabled, editIds }
  const version = await sha256Hex(JSON.stringify([versions, local, editIds]))
  if (!unchanged(source)) throw new Error('目标或数据已变化，请重新预览')
  const snapshot = {
    version, data, destination: destination(),
    hasOtherData: local.review.some(([, item]) => !!item.cards?.length) ||
      local.queue.some(([, pending]) => Object.keys(pending).length > 0) || !!editIds.length,
  }
  sources.set(snapshot, source)
  return snapshot
}

// 一次事务提交整个分区。重试也重读比较，避免覆盖预览期间另一标签页的新内容。
function commit(source: Source, db: Database, rows: Map<string, unknown>, previous: [string, unknown][]) {
  const expected = new Map(previous)
  return protectedWrite(() => openStore(db)('readwrite', store => new Promise<void>((resolve, reject) => {
    const tx = store.transaction
    tx.onabort = () => reject(tx.error ?? new Error('本机数据已变化'))
    tx.oncomplete = () => resolve()
    for (const [key, value] of rows) {
      const req = store.get(key)
      req.onsuccess = () => {
        if (!unchanged(source) || !deepEqual(req.result, expected.get(key))) return tx.abort()
        store.put(value, key)
      }
    }
  })))
}

async function write(part: Part, data: Backup, before: Snapshot, keys: Set<string>) {
  const source = sources.get(before)
  if (!source || !unchanged(source)) throw new Error('请重新预览')
  const { local, target } = source
  if (part === 'notes') {
    const rows = new Map([...keys].map(key => [
      'notes:' + key, notesFileOf(data.notes.filter(v => v.bookKey === key).map(v => v.note)),
    ]))
    await commit(source, 'juhua-notes', rows, local.notes)
    const active = useNotesStore.getState().bookKey
    const file = active && rows.get(active)
    if (file) useNotesStore.setState({ allNotes: file.notes, notes: visibleNotes(file.notes), sync: 'pending' })
  } else if (part === 'review') {
    const rows = new Map([...keys].map(key => [
      scopedStorageKey(target, key), { cards: data.review.filter(v => v.bookKey === key).map(v => v.card) },
    ]))
    await commit(source, 'juhua-review', rows, local.review)
    const active = useReviewStore.getState()
    const review = active.bookKey && active.scope === target && rows.get(scopedStorageKey(target, active.bookKey))
    if (review) useReviewStore.setState({ cards: review.cards, sync: 'pending' })
  } else if (part === 'study') {
    const previous = new Map(local.study)
    const rows = new Map<string, StudyData>()
    for (const entry of data.study) {
      if (!keys.has(entry.key)) continue
      const old = previous.get(entry.key) ?? emptyStudyData()
      const current = before.data.study.find(v => v.key === entry.key)
      const now = Math.max(Date.now(), (current?.updatedAt ?? 0) + 1, (current?.quizUpdatedAt ?? 0) + 1)
      rows.set(entry.key, {
        ...old, quiz: entry.quiz, answers: entry.answers, quizFp: entry.quizFp,
        ...(old.kit ? { kitUpdatedAt: old.kitUpdatedAt ?? old.updatedAt ?? 0 } : {}),
        artifactBookKey: entry.bookKey ?? old.artifactBookKey, updatedAt: now, quizUpdatedAt: now,
      })
    }
    await commit(source, 'juhua-study', rows, local.study)
    const key = useStudyStore.getState().bookKey
    const value = key && rows.get(key)
    if (key && value) useStudyStore.setState({
      data: value, stale: isStudyStale(value, key), staleParts: staleParts(value, key), sync: 'idle',
    })
  } else {
    await protectedWrite(async () => {
      if (!unchanged(source) || !deepEqual(useCollectionsStore.getState().doc, local.data.collections)) throw new Error('标签已变化')
      restoreCollections(data.collections)
    })
  }
  for (const edit of useLocalDataStatus.getState().edits.values()) {
    const key = part === 'notes' ? edit.key.slice('notes:'.length) : edit.key
    if (edit.kind === part && edit.target === target && keys.has(key) && source.editIds.includes(edit.id)) acknowledge(edit.id)
  }
}

export const restoreIO: RestoreIO = { read, write }
