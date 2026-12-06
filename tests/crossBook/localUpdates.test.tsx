import 'fake-indexeddb/auto'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import '@/i18n'
import { makeNote, type NotesFile } from '@/notes/notes'
import { notesDeps, notesKeyOf, useNotesStore } from '@/notes/notesStore'
import { buildCloudBook, persistLoadedBook } from '@/services/pipeline/cloudLoad'
import { readIndex } from '@/services/crossBook/store'
import { currentIndexScope, updateIndexedSummary } from '@/services/crossBook/updateLocal'
import { searchCrossBook } from '@/services/crossBook/match'
import { useWebDAVStore } from '@/stores/webdav'
import { useProcessingStore } from '@/stores/processing'
import { useProcessingRun, type ProcessingRunDeps } from '@/hooks/useProcessingRun'
import { createGenerationCounter } from '@/utils/runGuard'
import { mount } from '../uiTestUtils'

const h = vi.hoisted(() => ({
  pipeline: vi.fn(),
  save: vi.fn(),
  history: vi.fn(),
  sync: vi.fn(),
}))
vi.mock('@/services/ai', () => ({ AIService: class {} }))
vi.mock('@/services/pipeline/bookPipeline', () => ({ runBookPipeline: h.pipeline }))
vi.mock('@/services/pipeline/cloudResume', () => ({ loadCloudResume: vi.fn(), withCloudResume: vi.fn() }))
vi.mock('@/services/pipeline/persistence', () => ({
  createLocalPipelineCache: vi.fn(async () => null),
  saveChartsArtifact: h.save, readChartsArtifact: vi.fn(async () => null),
  recordHistory: h.history, syncSummaryResult: h.sync,
}))
vi.mock('@/services/notificationService', () => ({ notificationService: { sendTaskCompleteNotification: vi.fn(), sendErrorNotification: vi.fn() } }))

const originalDav = useWebDAVStore.getState().webdavConfig
const originalOptions = useProcessingStore.getState().processingOptions
const originalNotes = { ...notesDeps }
afterEach(async () => {
  await useNotesStore.getState().bind(null)
  Object.assign(notesDeps, originalNotes)
  useWebDAVStore.setState({ webdavConfig: originalDav })
  useProcessingStore.setState({ processingOptions: originalOptions })
  vi.unstubAllGlobals()
})

it('处理完成、云端缓存已打开、笔记改动将现有数据写进索引，无新增 DAV 或 AI 调用', async () => {
  const fetch = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async () => Response.json({}))
  vi.stubGlobal('fetch', fetch)
  useWebDAVStore.setState({
    webdavConfig: { ...originalDav, enabled: true, serverUrl: 'https://synthetic.invalid', username: 'local-updates', autoSync: false },
  })
  useProcessingStore.setState({ processingOptions: { ...originalOptions, processingMode: 'summary', enableNotification: false } })
  const scope = currentIndexScope()!.scopeKey
  const files = new Map<string, NotesFile>()
  notesDeps.backend = {
    load: async (key) => files.get(key),
    save: async (key, file) => { files.set(key, file) },
  }
  notesDeps.artifacts = { load: async () => ({ status: 'missing' }), save: async () => true }
  h.sync.mockResolvedValue({ mdFailed: false, chartsError: null })
  const chapters = [{ id: 'chapter-0', title: '章一', content: '敏感原文片段', summary: '已处理定稿', processed: true }]
  h.pipeline.mockResolvedValue({
    chapters, connections: '章间联系', overall: '全书综述',
    warnings: [], stats: { usable: 1, failed: 0, skipped: 0 },
  })
  let processBook: (() => Promise<void>) | undefined
  const deps: ProcessingRunDeps = {
    generationRef: { current: createGenerationCounter() }, file: new File(['test'], '处理书.md'),
    extractedChapters: chapters, selectedChapters: new Set(['chapter-0']), bookData: { title: '处理书', author: '合成' },
    customPrompt: '', getBookId: async () => null, cloudCacheKeyRef: { current: null },
    setBookSummary: vi.fn(), setBookMindMap: vi.fn(), clearResults: vi.fn(),
    onSummaryComplete: updateIndexedSummary,
  }
  function Process() {
    processBook = useProcessingRun(deps).processBook
    return null
  }
  const rendered = mount(<Process />)
  try {
    await act(async () => processBook?.())
  } finally {
    rendered.unmount()
  }
  expect(searchCrossBook(await readIndex(scope), '已处理定稿').groups).toHaveLength(1)

  const loaded = await buildCloudBook({
    content: '# 云端书\n\n**作者**: 合成\n\n## 章节摘要\n\n### 章一\n\n云端已打开',
    metaJson: null,
  }, { fileName: '云端书.md', fallbackTitle: '', idPrefix: 'cloud' })
  await persistLoadedBook(loaded!, { fileName: '云端书.md', mode: 'summary', fallbackModel: '' })
  expect(searchCrossBook(await readIndex(scope), '云端已打开').groups).toHaveLength(1)
  expect(searchCrossBook(await readIndex(scope), '敏感原文片段').groups).toHaveLength(0)

  await useNotesStore.getState().bind(notesKeyOf(loaded!.summary))
  const note = makeNote({ id: 'memo', chapterId: 'cloud-0', chapterIndex: 0, chapterTitle: '章一', selected: '云端已打开', comment: '新增批注' })!
  useNotesStore.getState().add(note)
  await vi.waitFor(async () => expect(searchCrossBook(await readIndex(scope), '新增批注').groups[0]?.hits[0].kind).toBe('note'))
  useNotesStore.getState().remove(note.id)
  await vi.waitFor(async () => expect(searchCrossBook(await readIndex(scope), '新增批注').groups).toEqual([]))
  expect(fetch.mock.calls.map(([input]) => String(input)).filter((url) => /\/api\/(?:dav|ai)/.test(url))).toEqual([])
})
