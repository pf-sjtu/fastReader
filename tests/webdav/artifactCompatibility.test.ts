import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useConfigStore } from '@/stores/configStore'
import { webdavService } from '@/services/webdavService'
import { webdavTargetKey } from '@/services/webdavProxyUtils'
import { DAV_CAPABILITY_EVENT } from '@/services/webdav/capabilities'
import { buildEnvelope, loadArtifactResult, syncContextFor, writeArtifact } from '@/services/artifacts'
import { createArtifactOutbox } from '@/services/artifacts/outbox'
import { gunzipToText } from '@/services/library/gzip'
import { createNotesArtifacts } from '@/notes/notesStore'
import { mergeStudyData, type StudyData } from '@/study/persistence'
import type { Quiz } from '@/study/schema'

const original = useConfigStore.getState().webdavConfig
const config = { ...original, serverUrl: 'https://dav.invalid', username: 'a', syncPath: '/notes', enabled: true }
const key = 'juhua-dav-capability:' + webdavTargetKey(config)
const bookKey = 'test|'
const verified = () => localStorage.setItem(key, JSON.stringify({ create: 'verified', replace: 'verified' }))
const quiz: Quiz = {
  version: 1, questions: ['a', 'b'].map(id => ({
    id, type: 'choice', question: id, options: ['a', 'b'], answerIndex: 0, explanation: '', chapterId: null, chapterTitle: '',
  })),
}
const dataOf = (id: string): StudyData => ({
  kit: null, quiz, quizFp: 'fp', answers: { [id]: { picked: 0, correct: true } }, updatedAt: 10,
})
const envelope = (data: StudyData) =>
  buildEnvelope({ kind: 'study', bookKey, title: 'test', inputsFp: 'fp', data, now: 10 })
const binary = (data: unknown) => new Uint8Array(new TextEncoder().encode(JSON.stringify(data))).buffer

beforeEach(() => {
  useConfigStore.setState({ webdavConfig: config })
  vi.spyOn(webdavService, 'isInitialized').mockReturnValue(true)
})
afterEach(() => {
  vi.restoreAllMocks()
  localStorage.removeItem(key)
  useConfigStore.setState({ webdavConfig: original })
})

it('弱端点两个设备各答一题，保留两份本机数据，明确验证后重读云端并合并答案', async () => {
  localStorage.setItem(key, JSON.stringify({ create: 'unreliable', replace: 'unreliable' }))
  let remote: StudyData | null = null
  const read = vi.spyOn(webdavService, 'getFileContents').mockImplementation(async () => remote
    ? { success: true, data: binary(envelope(remote)), etag: '"current"' }
    : { success: false, status: 404 })
  const put = vi.spyOn(webdavService, 'putFileContents').mockImplementation(async (_path, body) => {
    remote = JSON.parse(await gunzipToText(body as ArrayBuffer)).data
    return { success: true }
  })
  const attempts: string[] = []
  const queue = createArtifactOutbox<StudyData>('study-fixture', 5, () => false, async (_id, local) => {
    const ctx = syncContextFor(bookKey)
    const known = await loadArtifactResult<StudyData>('study', ctx)
    const data = known.status === 'ok' ? mergeStudyData(local, known.env.data, { remoteStale: false }).data : local
    const result = await writeArtifact(envelope(data), ctx, known)
    attempts.push(result)
    return result === 'saved'
  })
  try {
    const a = dataOf('a')
    const b = dataOf('b')
    await queue.enqueue('device-a', a)
    await queue.enqueue('device-b', b)
    await vi.waitFor(() => expect(attempts).toEqual(['failed', 'failed']), { timeout: 8000 })
    expect(read).toHaveBeenCalledTimes(2)
    expect(put).not.toHaveBeenCalled()
    expect(Object.keys(a.answers)).toEqual(['a'])
    expect(Object.keys(b.answers)).toEqual(['b'])
    verified()
    window.dispatchEvent(new Event(DAV_CAPABILITY_EVENT))
    await vi.waitFor(() => expect(attempts).toEqual(['failed', 'failed', 'saved', 'saved']), { timeout: 8000 })
    expect((remote as StudyData | null)?.answers).toEqual({ ...a.answers, ...b.answers })
    expect(read).toHaveBeenCalledTimes(4)
    expect(put.mock.calls.map(args => [args[2], args[3]])).toEqual([[false, undefined], [true, '"current"']])
  } finally { queue.reset() }
}, 20000)

it('可读笔记副本与信封分别核对条件，缺强标签、能力未知时均无 PUT', async () => {
  const read = vi.spyOn(webdavService, 'getFileContents').mockResolvedValue({ success: false, status: 404 })
  const put = vi.spyOn(webdavService, 'putFileContents').mockResolvedValue({ success: true })
  const notes = createNotesArtifacts()
  const file = { version: 2 as const, notes: [] }
  expect(await notes.save(bookKey, file)).toBe(false)
  verified()
  read.mockResolvedValueOnce({ success: false, status: 404 })
    .mockResolvedValueOnce({ success: true, data: 'old copy', etag: 'W/"copy"' })
  expect(await notes.save(bookKey, file)).toBe(false)
  expect(put).not.toHaveBeenCalled()
  read.mockResolvedValueOnce({ success: false, status: 404 })
    .mockResolvedValueOnce({ success: true, data: 'old copy', etag: '"copy"' })
  expect(await notes.save(bookKey, file)).toMatchObject({ notes: [] })
  expect(put.mock.calls.map(args => [args[2], args[3]])).toEqual([[false, undefined], [true, '"copy"']])
})
