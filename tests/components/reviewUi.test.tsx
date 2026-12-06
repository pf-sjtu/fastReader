import 'fake-indexeddb/auto'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import { StudyKitPanel } from '@/components/study/StudyKitPanel'
import { LibraryView } from '@/components/library/LibraryView'
import { emptyIndex } from '@/services/library/libraryIndex'
import { useLibraryStore } from '@/services/library/libraryStore'
import { webdavService } from '@/services/webdavService'
import type { LibraryEntry } from '@/services/library/types'
import { useConfigStore } from '@/stores/configStore'
import { useUsageStore } from '@/stores/usage'
import { bookKeyOf } from '@/services/artifacts/envelope'
import { emptyStudyData, studyKeyOf } from '@/study/persistence'
import { useStudyStore } from '@/study/studyStore'
import { useReviewStore } from '@/study/review/reviewStore'
import { useBookReview } from '@/study/review/useBookReview'
import type { ReviewSources } from '@/study/review/cards'
import { notesKeyOf, notesDeps, useNotesStore } from '@/notes/notesStore'
import type { BookSummary } from '@/types/book'
import { click, findButton, flush, mount, stubDomForRadix, waitFor, type Mounted } from '../uiTestUtils'
import rawSources from '../fixtures/review/sources.json'

const source = rawSources as ReviewSources
let mounted: Mounted | undefined
let priorLanguage: string
const webdav = useConfigStore.getState().webdavConfig
const fetchStub = vi.fn(async (_input: string | URL | Request) => Response.json({}))
const requestAddress = (input: string | URL | Request) => input instanceof Request ? input.url : String(input)

beforeEach(async () => {
  priorLanguage = i18n.language
  await i18n.changeLanguage('zh')
  fetchStub.mockClear()
  vi.stubGlobal('fetch', fetchStub)
  useConfigStore.setState({ webdavConfig: { ...webdav, enabled: false } })
  stubDomForRadix()
})

afterEach(async () => {
  mounted?.unmount()
  mounted = undefined
  await useReviewStore.getState().bind(null)
  useConfigStore.setState({ webdavConfig: webdav })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await i18n.changeLanguage(priorLanguage)
})

function ReviewWorkspace({ book }: { book: BookSummary }) {
  useBookReview(bookKeyOf(book), true)
  return <StudyKitPanel bookSummary={book} onJumpChapter={() => {}} />
}

function seedBook(title: string, data: Pick<ReviewSources, 'kit' | 'quiz'>) {
  const book: BookSummary = { title, author: '作者', chapters: [], connections: '', overallSummary: '' }
  useStudyStore.setState({
    artifactBookKey: bookKeyOf(book),
    bookKey: studyKeyOf(book),
    sync: 'idle',
    data: { ...emptyStudyData(), kit: data.kit ?? null, quiz: data.quiz ?? null },
  })
  return book
}

it('速读页开启并完成会话，零 AI 请求且用量不变，重新打开仍有进度', async () => {
  const kit = source.kit!
  const book = seedBook('复习会话测试', { kit: { ...kit, chapters: [{ ...kit.chapters[0], terms: kit.chapters[0].terms.slice(0, 1) }] } })
  const usageBefore = useUsageStore.getState()
  mounted = mount(<ReviewWorkspace book={book} />)
  await waitFor(() => expect(findButton('开始复习本书')).toBeDefined())
  expect(mounted.container.textContent).toContain('将生成 1 张卡片')
  expect(mounted.container.textContent).not.toContain('今日待复习')
  click(findButton('开始复习本书'))
  expect(mounted.container.textContent).toContain('今日待复习 1 张')
  click(findButton('开始复习'))
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(kit.chapters[0].terms[0].term)
  expect(findButton('记得')).toBeUndefined()
  click(findButton('翻面'))
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(kit.chapters[0].terms[0].definition)
  click(findButton('记得'))
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('本次复习了 1 张卡片')
  click(findButton('完成'))
  expect(mounted.container.textContent).toContain('今天没有到期的复习卡')
  expect(fetchStub.mock.calls.filter(([input]) => requestAddress(input).includes('/api/ai'))).toHaveLength(0)
  expect(useUsageStore.getState()).toBe(usageBefore)

  mounted.unmount()
  mounted = mount(<ReviewWorkspace book={book} />)
  await waitFor(() => expect(mounted?.container.textContent).toContain('今天没有到期的复习卡'))
  expect(useReviewStore.getState().cards?.[0]).toMatchObject({ box: 1, reviews: 1 })
})

it('复习已开启时，即使速读页卸载，自测作答与写批注也能增卡，删除批注来源写墓碑', async () => {
  const book = seedBook('复习来源事件测试', { quiz: source.quiz })
  const notesBackend = notesDeps.backend
  try {
    notesDeps.backend = { load: async () => null, save: async () => {} }
    useNotesStore.setState({ bookKey: notesKeyOf(book), notes: [], allNotes: [] })
    function Workspace({ showStudy }: { showStudy: boolean }) {
      useBookReview(bookKeyOf(book), true)
      return showStudy ? <StudyKitPanel bookSummary={book} onJumpChapter={() => {}} /> : null
    }
    mounted = mount(<Workspace showStudy />)
    await waitFor(() => expect(findButton('开始复习本书')).toBeDefined())
    click(findButton('开始复习本书'))
    expect(useReviewStore.getState().cards).toEqual([])
    mounted.rerender(<Workspace showStudy={false} />)
    act(() => useStudyStore.getState().recordAnswer('q1', 1, false))
    act(() => useNotesStore.getState().add(source.notes![0]))
    expect(useReviewStore.getState().cards).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: expect.stringMatching(/^quiz:/), box: 0 }),
      expect.objectContaining({ id: 'note:annotation-1', box: 0 }),
    ]))
    act(() => useNotesStore.getState().remove('annotation-1'))
    expect(useReviewStore.getState().cards?.find((card) => card.id === 'note:annotation-1')).toMatchObject({ deleted: true })
  } finally {
    notesDeps.backend = notesBackend
    await flush()
  }
})

it('会话能删除来源已更新的卡片，已删除的卡不计入本次复习张数', async () => {
  const chapter = source.kit!.chapters[0]
  const kit = { version: 1 as const, chapters: [{ ...chapter, terms: chapter.terms.slice(0, 1) }] }
  const book = seedBook('过期来源测试', { kit })
  mounted = mount(<ReviewWorkspace book={book} />)
  await waitFor(() => expect(findButton('开始复习本书')).toBeDefined())
  click(findButton('开始复习本书'))
  act(() => {
    useStudyStore.setState(({ data }) => ({ data: { ...data, kit: { ...kit, chapters: [{ ...chapter, terms: [] }] } } }))
  })
  click(findButton('开始复习'))
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('来源已更新')
  click(findButton('删除卡片'))
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('本次复习了 0 张卡片')
  expect(useReviewStore.getState().cards?.[0]).toMatchObject({ deleted: true })
})

it('书库首页只显示有到期卡的书，打开首页不请求 review.json.gz', async () => {
  useConfigStore.setState({ webdavConfig: { ...webdav, enabled: true } })
  const read = vi.spyOn(webdavService, 'getFileContents').mockImplementation(async () => { throw new Error('本测试禁止 WebDAV 请求') })
  const makeEntry = (title: string, reviewSummary: LibraryEntry['reviewSummary']): LibraryEntry => ({
    path: `/books/${title}.epub`, title, size: 100, mtime: '', status: 'done',
    stale: false, missingScans: 0, updatedAt: 1, reviewSummary,
  })
  const due = makeEntry('已到期', { due: 3, next: '2000-01-01' })
  const later = makeEntry('未到期', { due: 0, next: '2099-01-01' })
  const index = { ...emptyIndex(1), entries: { [due.path]: due, [later.path]: later } }
  useLibraryStore.setState({ index, catalog: {}, catalogLoaded: false })
  const open = vi.fn()
  mounted = mount(<LibraryView onOpenBook={open} />)
  await flush()
  const row = mounted.container.querySelector('[aria-label="今日待复习"]')
  expect(row?.textContent).toContain('已到期')
  expect(row?.textContent).toContain('3 张')
  expect(row?.textContent).not.toContain('未到期')
  click(row?.querySelector('button'))
  expect(open).toHaveBeenCalledWith(due, { readOnly: true })
  act(() => useLibraryStore.setState({ index: { ...index, entries: { [later.path]: later } } }))
  expect(mounted.container.querySelector('[aria-label="今日待复习"]')).toBeNull()
  expect(read).not.toHaveBeenCalled()
  expect(fetchStub.mock.calls.filter(([input]) => decodeURIComponent(requestAddress(input)).includes('review.json.gz'))).toHaveLength(0)
})
