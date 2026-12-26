// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clear, get, set } from 'idb-keyval'
import { makeNote, notesFileOf } from '@/notes/notes'
import { useConfigStore } from '@/stores/configStore'
import { useNotesStore } from '@/notes/notesStore'
import { useStudyStore, resetStudySync } from '@/study/studyStore'
import { emptyStudyData, mergeStudyData, studyKeyOf } from '@/study/persistence'
import { useReviewStore } from '@/study/review/reviewStore'
import { useCollectionsStore } from '@/stores/collections'
import { artifactTarget, buildEnvelope, bookFolderOf } from '@/services/artifacts'
import { sharedApi } from '@/services/shared/api'
import { webdavService } from '@/services/webdavService'
import { emptyBackup, encodeBackup, decodeBackup } from '@/services/localData/format'
import { restoreIO } from '@/services/localData/io'
import { emergencyBackup, readLocal } from '@/services/localData/local'
import { confirmRestore, previewRestore } from '@/services/localData/restore'
import { openStore } from '@/services/localData/storage'
import { useLocalDataStatus } from '@/services/localData/status'
import { LocalDataPanel } from '@/components/localData/LocalDataPanel'
import { LocalDataWarning } from '@/components/localData/LocalDataWarning'
import { click, findButton, mount } from '../uiTestUtils'

const bookKey = '样书|作者'
const key = 'notes:' + bookKey
const note = makeNote({ id: '1', selected: '原句', chapterId: 'c', chapterTitle: '节', chapterIndex: 0, now: 10 })!
const backup = { ...emptyBackup(), notes: [{ bookKey, note }] }

beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto)
  vi.spyOn(sharedApi, 'getState').mockResolvedValue({ initialized: true, sections: {}, missing: [] })
  const stores = ['juhua-notes', 'juhua-study', 'juhua-review', 'juhua-artifact-outbox'] as const
  await Promise.all(stores.map(name => clear(openStore(name))))
  useNotesStore.setState({ bookKey: null, notes: [], allNotes: [] })
  useStudyStore.setState({ bookKey: null, data: emptyStudyData() })
  resetStudySync()
  await useReviewStore.getState().bind(null)
  useCollectionsStore.setState({ doc: emptyBackup().collections })
  useLocalDataStatus.setState({ edits: new Map(), paid: new Set() })
  const state = useConfigStore.getState()
  vi.spyOn(useConfigStore, 'getState').mockReturnValue({ ...state, webdavConfig: { ...state.webdavConfig, enabled: false } })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('本机预览无写入，确认按事务恢复，保留原速读包，二次导入不重复', async () => {
  const data = structuredClone(backup)
  data.study.push({
    key: 'study2:abc', quizFp: 'study2:abc', bookKey,
    quiz: { version: 1, questions: [{ id: 'q1', type: 'short', question: '问', answer: '答',
      explanation: '', chapterId: null, chapterTitle: '' }] }, answers: { q1: { picked: null, correct: false } },
  })
  data.review.push({ bookKey, card: { id: 'note:1', front: '问', back: '答', box: 1, due: '2027-01-01',
    reviews: 1, lapses: 0, sourceStale: false, updatedAt: 1 } })
  await set('study2:abc', { kit: { version: 1, chapters: [] }, quiz: null, answers: {}, updatedAt: 1000 }, openStore('juhua-study'))
  const preview = await previewRestore(data, true, restoreIO)
  expect(await get(key, openStore('juhua-notes'))).toBeUndefined()
  expect(await confirmRestore(preview, new Set(), restoreIO)).toEqual(['笔记', '复习', '自测与答题'])
  const saved = (await readLocal()).data
  expect(saved.notes).toEqual(data.notes)
  expect(saved.review).toEqual(data.review)
  expect(saved.study[0].answers).toEqual(data.study[0].answers)
  const restored = await get('study2:abc', openStore('juhua-study'))
  expect(restored.kitUpdatedAt).toBe(1000)
  const remote = { ...emptyStudyData(), kit: { version: 1 as const, chapters: [], title: '新版' }, kitUpdatedAt: 2000 }
  expect(mergeStudyData(restored, remote, { remoteStale: false, newestParts: true }).data.kit).toEqual(remote.kit)
  expect((await previewRestore(data, false, restoreIO)).rows.every(row => row.decision === '跳过')).toBe(true)
})

it('队列仅存版本也能进入备份；本机或云端较新都不覆盖，读取失败拒绝预览', async () => {
  const newer = { ...note, updatedAt: 20, comment: '本机更新' }
  await set(JSON.stringify(['notes', artifactTarget()]), { slot: { id: '1', key, value: [newer] } }, openStore('juhua-artifact-outbox'))
  expect((await readLocal()).data.notes[0].note).toEqual(newer)
  expect((await previewRestore(backup, false, restoreIO)).rows[0].decision).toBe('跳过')
  await clear(openStore('juhua-artifact-outbox'))
  useConfigStore.getState().webdavConfig.enabled = true
  vi.spyOn(webdavService, 'isInitialized').mockReturnValue(true)
  const env = buildEnvelope({ kind: 'notes', bookKey, title: '样书', data: notesFileOf([newer]), now: 20 })
  const read = vi.spyOn(webdavService, 'getFileContents').mockImplementation(async path =>
    path.endsWith('/notes.json.gz') ? { success: true, data: new Uint8Array(new TextEncoder().encode(JSON.stringify(env))).buffer } : { success: false, status: 404 })
  const preview = await previewRestore(backup, false, restoreIO)
  expect(preview.rows[0].decision).toBe('跳过')
  read.mockResolvedValue({ success: false, status: 503 })
  await expect(confirmRestore(preview, new Set(), restoreIO)).rejects.toThrow()
  expect(await get(key, openStore('juhua-notes'))).toBeUndefined()
})

it('主库及队列均不可写，显示常驻提示并能仅从内存生成可恢复的 ZIP', async () => {
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new Error('unavailable') })
  useNotesStore.setState({ bookKey: key })
  useNotesStore.getState().add(note)
  await vi.waitFor(() => expect([...useLocalDataStatus.getState().edits.values()][0]?.failed).toBe(true))
  const ui = mount(<LocalDataWarning />)
  try {
    expect(ui.container.textContent).toContain('这条笔记还没有保存')
    expect(findButton('导出未保存的内容')).toBeDefined()
    const file = await encodeBackup(emergencyBackup())
    expect((await decodeBackup(file.bytes)).notes).toEqual(backup.notes)
  } finally { ui.unmount() }
})

it('标签待写槽失败有提示，保留内存中的标签关系', async () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
  useCollectionsStore.getState().addTag('book', '文学')
  await vi.waitFor(() => expect([...useLocalDataStatus.getState().edits.values()][0]?.failed).toBe(true))
  expect(emergencyBackup().collections.bookTags.book).toBeDefined()
})

it('界面默认合并，用户选择后才允许恢复', async () => {
  const ui = mount(<LocalDataPanel />)
  try {
    const input = ui.container.querySelector<HTMLInputElement>('input[type=file]')!
    const { bytes } = await encodeBackup(backup)
    Object.defineProperty(input, 'files', { value: [{ arrayBuffer: async () => bytes }] })
    act(() => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
      expect(ui.container.textContent).toContain('待确认')
    }, { timeout: 5000 })
    const confirm = findButton('确认恢复并按当前设置同步')
    expect(confirm?.disabled).toBe(true)
    expect(ui.container.textContent).toContain('待确认')
    click(ui.container.querySelector('input[type=checkbox]'))
    expect(confirm?.disabled).toBe(false)
    expect(await get(key, openStore('juhua-notes'))).toBeUndefined()
  } finally { ui.unmount() }
})

const book = { title: '样书', author: '作者', chapters: [], overallSummary: '' }
const fp = studyKeyOf(book)
const quiz = { version: 1 as const, questions: [{ id: 'q1', type: 'short' as const, question: '问题',
  answer: '参考答案', explanation: '', chapterTitle: '', chapterId: null }] }
const card = { id: 'note:n', front: '问', back: '答', box: 1, due: '2027-01-01',
  reviews: 1, lapses: 0, sourceStale: false, updatedAt: 1 }

it('禁用 WebDAV，主库写失败后重开书籍可见仅存队列的笔记与答题', async () => {
  const original = IDBObjectStore.prototype.put
  const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args) {
    if (['juhua-notes', 'juhua-study'].includes(this.transaction.db.name)) throw new Error('disk')
    return original.apply(this, args)
  })
  await useNotesStore.getState().bind(key)
  useNotesStore.getState().add(note)
  await useStudyStore.getState().bind(book)
  useStudyStore.setState({ data: { ...emptyStudyData(), quiz, quizFp: fp } })
  useStudyStore.getState().recordAnswer('q1', null, true)
  await vi.waitFor(() => expect(useLocalDataStatus.getState().edits.size).toBe(0))
  expect(await get(key, openStore('juhua-notes'))).toBeUndefined()
  expect(await get(fp, openStore('juhua-study'))).toBeUndefined()
  put.mockRestore()
  await useNotesStore.getState().bind(null)
  resetStudySync()
  await useStudyStore.getState().bind(book)
  await useNotesStore.getState().bind(key)
  expect.soft(useStudyStore.getState().data.answers.q1?.correct).toBe(true)
  expect(useNotesStore.getState().notes).toEqual([note])
})

it('复习合并仅存队列的进度，隔离另一目录，保留较新的本机卡片', async () => {
  const target = artifactTarget()
  await set(target + '::' + bookKey, { cards: [card] }, openStore('juhua-review'))
  for (const scope of [target, 'other']) {
    await set(JSON.stringify(['review', scope]), { slot: { id: '2', key: bookKey,
      value: [{ ...card, reviews: 0, updatedAt: 0 }, { ...card, id: 'note:b', reviews: scope === target ? 2 : 9 }] } },
      openStore('juhua-artifact-outbox'))
  }
  await useReviewStore.getState().bind(bookKey)
  expect(useReviewStore.getState().cards?.map(c => c.reviews).sort()).toEqual([1, 2])
})

it('应急导出仅包含当前目标失败版本和共享标签，提示切回其他目标', async () => {
  const failed = { kind: 'review' as const, target: artifactTarget(), key: bookKey, value: [card], id: '1', failed: true }
  const shared = { ...emptyBackup().collections, tags: { t: { name: '共享', createdAt: 0 } } }
  useNotesStore.setState({ bookKey: key, allNotes: [note], notes: [note] })
  useLocalDataStatus.setState({ edits: new Map<string, import('@/services/localData/status').PendingEdit>([
    ['one', failed],
    ['two', { ...failed, id: '2', target: 'other', value: [{ ...card, front: '其他目录', updatedAt: 55 }] }],
    ['three', { ...failed, id: '3', key: 'pending', failed: false }],
    ['four', { ...failed, kind: 'notes', id: '4', key, target: 'other', value: [note] }],
    ['five', { ...failed, kind: 'collections', id: '5', target: 'shared', value: shared }],
  ]) })
  expect(emergencyBackup().review.map(v => v.card.front)).toEqual(['问'])
  expect(emergencyBackup().notes).toEqual([])
  expect(emergencyBackup().collections).toEqual(shared)
  expect(emergencyBackup('other').notes).toEqual(backup.notes)
  expect((await readLocal()).data.notes).toEqual([])
  const ui = mount(<LocalDataWarning />)
  try { expect(ui.container.textContent).toContain('切回') } finally { ui.unmount() }
})

it('高版本笔记、共享标签只影响对应导出部分，恢复仍拒绝读写', async () => {
  await set(key, notesFileOf([note]), openStore('juhua-notes'))
  await set('notes:新版|', { version: 4, notes: [] }, openStore('juhua-notes'))
  useCollectionsStore.setState({ doc: { ...emptyBackup().collections, version: 2 } })
  const local = await readLocal(artifactTarget(), 'export')
  expect(local.skipped).toHaveLength(2)
  const file = await encodeBackup(local.data)
  expect((await decodeBackup(file.bytes)).notes).toEqual(backup.notes)
  await expect(previewRestore(backup, false, restoreIO)).rejects.toThrow()
  await clear(openStore('juhua-notes'))
  await expect(previewRestore(backup, false, restoreIO)).rejects.toThrow()
})

it('旧答题记录缺书名时，本机键等于云端新指纹也须预览题集冲突，空指纹拒绝', async () => {
  const data = emptyBackup()
  data.study.push({ key: fp, quizFp: 'study:old', quiz, answers: {} })
  // 另有同书的带书名记录时，旧实现不会再走仅存一项时的 [fp] 兜底。
  data.study.push({ key: 'study2:abc', quizFp: 'study2:abc', bookKey, quiz, answers: {} })
  useConfigStore.getState().webdavConfig.enabled = true
  vi.spyOn(webdavService, 'isInitialized').mockReturnValue(true)
  vi.spyOn(webdavService, 'getDirectoryContents').mockResolvedValue({ success: true, data: [
    { basename: bookFolderOf(bookKey), type: 'directory', filename: 'dir', size: 0, lastmod: '' },
  ] })
  let remoteFp = fp
  vi.spyOn(webdavService, 'getFileContents').mockImplementation(async path => {
    const env = buildEnvelope({ kind: 'study', bookKey, title: '样书', inputsFp: remoteFp, now: 10,
      data: { ...emptyStudyData(), quiz: { ...quiz, questions: [{ ...quiz.questions[0], question: '新题' }] } } })
    return path.endsWith('/study.json.gz')
      ? { success: true, data: new Uint8Array(new TextEncoder().encode(JSON.stringify(env))).buffer }
      : { success: false, status: 404 }
  })
  expect((await previewRestore(data, false, restoreIO)).rows.map(row => row.decision)).toEqual(['冲突', '冲突'])
  remoteFp = ''
  await expect(previewRestore(data, false, restoreIO)).rejects.toThrow()
})
