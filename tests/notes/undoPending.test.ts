import 'fake-indexeddb/auto'
import { get, set } from 'idb-keyval'
import { expect, it, vi } from 'vitest'
import { makeNote, type Note } from '@/notes/notes'
import { notesDeps, useNotesStore } from '@/notes/notesStore'
import { artifactTarget } from '@/services/artifacts'
import type { Entry } from '@/services/artifacts/outbox'
import { useLocalDataStatus } from '@/services/localData/status'
import { openStore } from '@/services/localData/storage'
import { useConfigStore } from '@/stores/configStore'

it('主库失败但队列已落盘，跨书撤销仍保留磁盘待传笔记并隔离其他目录', async () => {
  const config = useConfigStore.getState()
  vi.spyOn(useConfigStore, 'getState').mockReturnValue({ ...config, webdavConfig: { ...config.webdavConfig, enabled: false } })
  const state = useNotesStore.getState
  const key = 'notes:原书|'
  const target = artifactTarget()
  const queue = openStore('juhua-artifact-outbox')
  const read = () => get<Record<string, Entry<Note[]>>>(JSON.stringify(['notes', target]), queue)
  const first = makeNote({ id: 'a', chapterId: '1', chapterIndex: 0, chapterTitle: '章', selected: '原文' })!
  const second = { ...first, id: 'b', comment: '只写入了队列' }
  try {
    await state().bind(key)
    state().add(first)
    const deleted = state().remove(first.id)!
    await vi.waitFor(async () => expect((await notesDeps.backend.load(key))).toMatchObject({ notes: [deleted] }))
    vi.spyOn(notesDeps.backend, 'save').mockRejectedValueOnce(new Error('disk full'))
    state().add(second)
    await vi.waitFor(() => expect(useLocalDataStatus.getState().edits.size).toBe(0))
    expect(await notesDeps.backend.load(key)).toMatchObject({ notes: [deleted] })
    expect(Object.values((await read())!)[0].value).toContainEqual(second)
    await set(JSON.stringify(['notes', 'another']), {
      other: { key, id: 'foreign', value: [{ ...first, id: 'foreign' }] },
    }, queue)
    await state().bind('notes:另一本书|')
    expect(await state().restoreDeleted(key, deleted, target)).toBe(true)
    expect(state().notes).toEqual([])
    await state().bind(key)
    expect(state().notes).toEqual([{ ...first, updatedAt: deleted.updatedAt + 1 }, second])
    expect(Object.values((await read())!)[0].value).toEqual(state().notes)
  } finally {
    await state().bind(null)
    vi.restoreAllMocks()
  }
})
