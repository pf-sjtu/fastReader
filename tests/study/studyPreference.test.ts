import { afterEach, expect, it, vi } from 'vitest'

const key = 'juhua.study.auto'
const book = {
  title: '旧书', overallSummary: '',
  chapters: [{ id: 'a', title: '甲', content: '', summary: '已有摘要', processed: true }],
}

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.removeItem(key)
})

it.each([
  [null, 0], ['on', 2], ['off', 0], ['ON', 0], ['无法读取', 0],
] as const)('重新载入时偏好为 %s，模型调用 %i 次', async (value, calls) => {
  vi.resetModules()
  if (value === '无法读取') {
    const original = Storage.prototype.getItem
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, name) {
      if (name === key) throw new Error('拒绝读取')
      return original.call(this, name)
    })
  } else if (value !== null) localStorage.setItem(key, value)
  const { useStudyStore, studyDeps, resetStudySync } = await import('@/study/studyStore')
  const request = vi.fn()
  studyDeps.backend = { load: async () => null, save: async () => {}, remove: async () => {} }
  studyDeps.artifacts = { ctx: () => null, load: vi.fn(), save: vi.fn() }
  studyDeps.createAI = () => ({
    generateStudyKit: async () => { request(); return { version: 1, chapters: [] } },
    generateQuiz: async () => { request(); return { version: 1, questions: [] } },
  }) as never
  const state = useStudyStore.getState()
  await state.bind(book)
  await state.autoGenerate(book)
  resetStudySync()
  expect(request).toHaveBeenCalledTimes(calls)
  expect(state.auto).toBe(value === 'on')
})
