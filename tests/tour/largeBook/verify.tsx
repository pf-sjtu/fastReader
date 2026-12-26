import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { createGenerationCounter } from '@/utils/runGuard'
import { useBookFile } from '@/hooks/useBookFile'
import { extractPlainBook } from '@/services/pipeline/extractPlainBook'
import { createLocalPipelineCache } from '@/services/pipeline/persistence'
import { bookIdentity } from '@/services/pipeline/cacheKeys'
import { searchBook } from '@/services/search/search'
import { createSourceNoteLocator } from '@/notes/sourceNote'
import type { ChapterData } from '@/types/chapter'
import type { safeRunPreflight } from '@/services/preflight/report'

function equivalent(a: unknown, b: unknown, label: string) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw Error(label + ' 不一致')
}

export async function verify(previousPreflight: typeof safeRunPreflight) {
  const file = new File([await (await fetch('/book.md')).blob()], 'book.md')
  const NativeWorker = window.Worker
  let started = 0
  let stopped = 0
  const generation = { current: createGenerationCounter() }
  let hook!: ReturnType<typeof useBookFile>
  function Reader() {
    hook = useBookFile(generation)
    return null
  }
  const root = createRoot(document.createElement('div'))
  try {
    window.Worker = class extends NativeWorker {
      constructor(url: URL | string, opts?: WorkerOptions) { super(url, opts); started++ }
      terminate() { stopped++; super.terminate() }
    }
    flushSync(() => root.render(<Reader />))
    const old = hook.extractChapters(file)
    await new Promise(resolve => setTimeout(resolve, 20))
    equivalent([started, stopped], [1, 0], '切书前 Worker')
    generation.current.bump()
    hook.resetFile()
    await hook.extractChapters(new File(['# 新书\n新正文'], 'new.md'))
    await old
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    equivalent(hook.extractedChapters, [{ id: '1', title: '新书', content: '新正文' }], '切书')
    equivalent([started, stopped], [1, 1], '切书释放')
    const result = await extractPlainBook(file, new AbortController().signal)
    equivalent([started, stopped], [2, 2], '成功释放')
    Reflect.deleteProperty(window, 'Worker')
    if (typeof Worker !== 'undefined') throw Error('未禁用 Worker')
    const baseline = await extractPlainBook(file, new AbortController().signal)
    equivalent(result.report, baseline.report, '预检')
    equivalent(result.report, previousPreflight({ chapters: baseline.chapters, format: 'text' }), '原版预检')
    equivalent(result.chapters.length, 1000, 'Worker 章数')
    equivalent(baseline.chapters.length, 1000, '兼容路径章数')
    const bookId = await bookIdentity(file)
    const keys: string[] = []
    const cache = await createLocalPipelineCache({
      bookId, modelId: 'test', bookType: 'non-fiction', promptConfig: null, outputLanguage: 'auto', legacyBookIds: [],
    }, {
      get: async key => { keys.push(key); return null },
      set: async () => { throw Error('不得写缓存') },
      deleteByPrefix: async () => { throw Error('不得清缓存') },
    })
    if (!cache) throw Error('缓存不可用')
    const inspect = async (chapter: ChapterData) => {
      await cache.getChapter('summary', chapter)
      const quote = '定位样本' + chapter.id + '号'
      const search = searchBook({ query: quote, scopes: { source: true, summary: false, note: false },
        sources: { chapters: [chapter] }, summaryChapters: [], notes: [], ignorePunct: false })
      const note = createSourceNoteLocator(chapter.content).locate({ quote, prefix: '', suffix: '', block: 0 })
      if (search.scopes[0]?.total !== 1 || note?.start !== 0) throw Error('原文定位失败 ' + chapter.id)
      return { key: keys.pop(), search, note }
    }
    for (const [i, actual] of result.chapters.entries()) {
      const expected = baseline.chapters[i]
      equivalent(actual, expected, '章节 ' + i)
      const reference = await inspect(expected)
      if (!reference.key) throw Error('没有生成章节键')
      equivalent(await inspect(actual), reference, '缓存、搜索、笔记 ' + i)
    }
    return { chapters: result.chapters.length, started, stopped, switched: true, fallback: true }
  } finally {
    window.Worker = NativeWorker
    root.unmount()
  }
}
