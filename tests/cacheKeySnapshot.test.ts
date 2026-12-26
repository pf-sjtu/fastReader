import 'fake-indexeddb/auto'
import { expect, it, vi } from 'vitest'
import guide from '@/services/prompts/config/rich-blocks-guide.md?raw'
import type { LocalCacheContext } from '@/services/pipeline/persistence'
import depthCases from './fixtures/adaptive-extraction.json'
import snapshot from './fixtures/cache-keys/snapshot.json'

it.each(['lf', 'crlf'] as const)('拆分前后的章节缓存读写键逐字一致（%s 检出）', async (eol) => {
  // 同一份源文件分别走 LF/CRLF 检出。只替换原样导入的指南换行，真实哈希与缓存逻辑不变。
  vi.resetModules()
  vi.doMock('@/services/prompts/config/rich-blocks-guide.md?raw', () => ({
    default: guide.replace(/\r?\n/g, eol === 'lf' ? '\n' : '\r\n'),
  }))
  const [{ CacheService }, { bookIdentity }, { createLocalPipelineCache }] = await Promise.all([
    import('@/services/cacheService'),
    import('@/services/pipeline/cacheKeys'),
    import('@/services/pipeline/persistence'),
  ])
  const store = new CacheService({ dbName: `cache-key-snapshot-${eol}` })
  const reads = vi.spyOn(store, 'get')
  const writes = vi.spyOn(store, 'set')
  const bookId = await bookIdentity(new File(['# 第一章\n固定原文。'], '固定书目.md', { lastModified: 1_700_000_000_000 }))
  const base = {
    bookId,
    modelId: 'openai:gpt-4o',
    outputLanguage: 'zh',
    bookType: 'non-fiction',
    promptConfig: null,
  } satisfies LocalCacheContext
  const chapter = { id: 'chapter/1', title: '第一章', content: '固定原文。\n第二段。' }
  const cases = [
    { name: 'default-summary', kind: 'summary', context: base, chapter },
    { name: 'default-mindmap', kind: 'mindmap', context: base, chapter },
    { name: 'legacy-prompt-fallback', kind: 'summary', context: { ...base, customPrompt: '保留专有名词。' }, chapter },
    {
      name: 'fiction-with-book-context',
      kind: 'summary',
      context: { ...base, bookType: 'fiction', outputLanguage: 'en', bookContext: true },
      chapter: { ...chapter, bookContext: '固定的全书摘要。' },
    },
  ] as const
  const actual = {}
  for (const { name, kind, context, chapter } of cases) {
    reads.mockClear()
    writes.mockClear()
    const cache = await createLocalPipelineCache(context, store)
    if (!cache) throw new Error('无法构造章节缓存')
    await cache.getChapter(kind, chapter)
    // 先采集所有未命中时尝试的键，再锁定写入键与写后读到的结果。
    const readKeys = reads.mock.calls.map(([key]) => key)
    await cache.setChapter(kind, chapter, name)
    expect(await cache.getChapter(kind, chapter)).toBe(name)
    Object.assign(actual, { [name]: { readKeys, writeKey: writes.mock.calls[0]?.[0], configFp: cache.configFp } })
  }
  expect(actual).toEqual(snapshot[eol])

  // 历史指南按检出换行原样参与哈希。标准档应保留各自的旧键。
  const control = await createLocalPipelineCache({ ...base, bookId: 'depth-control', modelId: 'offline' }, store)
  if (!control) throw new Error('无法构造标准档缓存')
  for (const ch of depthCases) {
    for (const input of [ch, { ...ch, extractionDepth: 'standard' as const }]) {
      reads.mockClear()
      await control.getChapter('summary', input)
      expect(reads.mock.calls.map(([key]) => key)).toEqual([ch.key[eol]])
    }
  }
})
