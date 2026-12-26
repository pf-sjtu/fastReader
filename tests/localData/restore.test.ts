// @vitest-environment node
import { expect, it, vi } from 'vitest'
import JSZip from 'jszip'
import { makeNote } from '@/notes/notes'
import { decodeBackup, emptyBackup, encodeBackup, type Backup } from '@/services/localData/format'
import { confirmRestore, previewRestore, type RestoreIO } from '@/services/localData/restore'

const bookKey = '样书|作者'
function sample(): Backup {
  const data = emptyBackup()
  const note = makeNote({ id: 'a', chapterId: '1', chapterTitle: '一', chapterIndex: 0,
    selected: '节选', chapterText: '前文 节选 后文', now: 100 })!
  data.notes.push({ bookKey, note })
  data.review.push({ bookKey, card: { id: 'note:a', front: '题面', back: '答案', box: 1, due: '2027-01-01',
    reviews: 2, lapses: 0, sourceStale: false, updatedAt: 100 } })
  data.study.push({
    key: 'study2:abc', bookKey, quizFp: 'study2:abc',
    quiz: { version: 1, questions: [{ id: 'q1', type: 'short', question: '问题', answer: '答案',
      explanation: '', chapterId: null, chapterTitle: '' }] },
    answers: { q1: { picked: null, correct: true } },
  })
  data.collections.tags.t = { name: '文学', createdAt: 0 }
  data.collections.bookTags.b = { t: 1 }
  data.collections.lists.l = { name: '书单', createdAt: 1, items: { b: { pos: 1, title: '样书' } } }
  return data
}
function fixture(data = emptyBackup()) {
  const state = { data, version: '1', destination: '/旧目录', fail: '' }
  const io: RestoreIO = {
    read: vi.fn(async () => structuredClone(state)),
    write: vi.fn(async (part, result) => {
      if (part === state.fail) throw new DOMException('空间不足', 'QuotaExceededError')
      Object.assign(state.data, { [part]: result[part] })
    }),
  }
  return { state, io }
}

it('真实 ZIP 只含白名单字段，校验通过后恢复全新环境，重复导入全部跳过', async () => {
  const input = sample()
  for (const value of [input.notes[0].note, input.review[0].card, input.study[0], input.collections.tags.t]) {
    Object.assign(value, { password: 'SECRET', apiKey: 'SECRET', chapterText: 'WHOLE_BOOK' })
  }
  const { bytes, manifest } = await encodeBackup(input)
  const zip = await JSZip.loadAsync(bytes)
  expect(Object.keys(zip.files)).toHaveLength(5)
  expect(manifest.sections.collections.count).toBe(2)
  for (const entry of Object.values(zip.files)) expect(await entry.async('string')).not.toMatch(/SECRET|WHOLE_BOOK/)
  const backup = await decodeBackup(bytes)
  expect(backup).toEqual(sample())
  const { io, state } = fixture()
  const preview = await previewRestore(backup, true, io)
  expect(io.write).not.toHaveBeenCalled()
  expect(await confirmRestore(preview, new Set(), io)).toHaveLength(4)
  expect(state.data).toEqual(sample())
  expect((await previewRestore(backup, false, io)).rows.every(row => row.decision === '跳过')).toBe(true)
  await expect(previewRestore(backup, true, io)).rejects.toThrow('已有')
})

it('文件篡改、版本更高均拒绝', async () => {
  const { bytes, manifest } = await encodeBackup(sample())
  const zip = await JSZip.loadAsync(bytes)
  zip.file('notes.json', '[]')
  await expect(decodeBackup(await zip.generateAsync({ type: 'arraybuffer' }))).rejects.toThrow('校验失败')
  zip.file('manifest.json', JSON.stringify({ ...manifest, version: 2 }))
  await expect(decodeBackup(await zip.generateAsync({ type: 'arraybuffer' }))).rejects.toThrow('版本')
})

it.each([true, false])('删除 31 天墓碑已回收，书内还有其它笔记 %s，默认不复活', async sameBook => {
  const old = sample()
  old.notes[0].note.updatedAt = Date.now() - 31 * 86400000
  const current = sample()
  current.notes[0].note.id = 'b'
  if (!sameBook) current.notes[0].bookKey = '另一本|'
  const { io } = fixture(current)
  const preview = await previewRestore(old, false, io)
  expect(preview.rows[0].decision).toBe('待确认')
  await confirmRestore(preview, new Set(), io)
  expect(io.write).not.toHaveBeenCalled()
})

it('现存墓碑、较新记录优先，标签成员与同指纹不同题集逐组选择', async () => {
  const old = sample()
  const data = sample()
  data.notes[0].note = { ...data.notes[0].note, updatedAt: 80, deleted: true }
  data.review[0].card.updatedAt = 110
  data.collections.tags.t.name = '新名称'
  data.collections.lists.l.items = {}
  data.study[0].quiz.questions[0].question = '另一个问题'
  data.study[0].answers.q1.correct = false
  const { io, state } = fixture(data)
  const preview = await previewRestore(old, false, io)
  expect(preview.rows.map(r => r.decision)).toEqual(['跳过', '跳过', '冲突', '冲突', '冲突'])
  await confirmRestore(preview, new Set([0, 1, 2, 4]), io)
  expect(state.data.notes[0].note.deleted).toBe(true)
  expect(state.data.review[0].card.updatedAt).toBe(110)
  expect(state.data.study).toEqual(old.study)
  expect(state.data.collections.tags.t.name).toBe('新名称')
  expect(state.data.collections.lists).toEqual(old.collections.lists)
})

it('目标、分区版本或内容变化及二次读取失败都不写入', async () => {
  for (const mutate of [{ destination: '/新' }, { version: '2' }, { data: sample() }]) {
    const { io, state } = fixture()
    const preview = await previewRestore(sample(), true, io)
    Object.assign(state, mutate)
    await expect(confirmRestore(preview, new Set(), io)).rejects.toThrow('重新预览')
    expect(io.write).not.toHaveBeenCalled()
  }
  const { io } = fixture()
  const preview = await previewRestore(sample(), true, io)
  vi.mocked(io.read).mockRejectedValue(new Error('offline'))
  await expect(confirmRestore(preview, new Set(), io)).rejects.toThrow('offline')
  expect(io.write).not.toHaveBeenCalled()
})

it('中途空间耗尽告知成功分区，合并重试不会重复或覆盖已恢复条目', async () => {
  const { io, state } = fixture()
  state.fail = 'review'
  await expect(confirmRestore(await previewRestore(sample(), true, io), new Set(), io)).rejects.toThrow('已恢复分区：笔记')
  state.fail = ''
  const retry = await previewRestore(sample(), false, io)
  expect(retry.rows[0].decision).toBe('跳过')
  await confirmRestore(retry, new Set([1, 2, 3, 4]), io)
  expect(state.data).toEqual(sample())
})
