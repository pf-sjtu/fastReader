/**
 * 单章重生成的流式预览（add-streaming-output）：
 * - 流式只改呈现：带预览回调与不带时，写进缓存的键和值逐字节相同；
 * - 整书 / 批量 / 补跑失败章路径不传回调（provider 收到的选项里没有 onDelta）；
 * - 缓存命中不调用模型、不发预览事件；中途取消不写缓存。
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('../../src/services/webdavService', () => ({ webdavService: { isInitialized: () => false } }))
vi.mock('../../src/stores/configStore', () => ({
  useConfigStore: { getState: () => ({ webdavConfig: { enabled: false, syncPath: '/fr' } }) },
}))

import { runBookPipeline, type ChapterInput, type ChapterStreamEvent, type PipelineAI } from '../../src/services/pipeline/bookPipeline'
import { createLocalPipelineCache, type LocalCacheContext } from '../../src/services/pipeline/persistence'
import { runChapterRegeneration } from '../../src/services/regeneration/regenerate'
import { clearRegenPreviewExcept, previewFor, startRegenPreview, useRegenPreviewStore } from '../../src/services/regeneration/regenPreview'
import type { AICallOptions } from '../../src/services/ai/types'
import { memStore } from './helpers'

const cacheCtx: LocalCacheContext = { bookId: 'book-stream', modelId: 'openai:m', outputLanguage: 'zh', bookType: 'non-fiction', promptConfig: null, customPrompt: '' }
const chapters: ChapterInput[] = [1, 2].map((i) => ({ id: `chapter-${i}`, title: `第${i}章`, content: `第${i}章的合成正文。`.repeat(200) }))
const META = '\n\n<!--juhua:meta-->\n{"oneLine":"一句话","takeaways":["要点"],"entities":[],"terms":[]}'
const LONG = '**要点**：' + '这一章讲了很多内容。'.repeat(30)

/** 假 AI：按 onDelta 分三段吐出，再返回完整原始文本；记录每次收到的选项 */
function streamingAI(outputs: string[]) {
  const seen: AICallOptions[] = []
  let n = 0
  const ai: PipelineAI = {
    summarizeChapter: async (_t, _c, _b, _l, _e, opts) => {
      seen.push(opts ?? {})
      const raw = outputs[Math.min(n++, outputs.length - 1)]
      for (const cut of [5, 20, raw.length]) opts?.onDelta?.(raw.slice(0, cut))
      if (opts?.signal?.aborted) throw new DOMException('aborted', 'AbortError')
      return raw
    },
    analyzeConnections: async () => '',
    generateOverallSummary: async () => '',
    generateKeyCharts: async () => null as never,
    generateChapterMindMap: async () => null,
    generateCombinedMindMap: async () => null,
  }
  return { ai, seen }
}

async function regen(store: ReturnType<typeof memStore>, ai: PipelineAI, onChapterStream?: (e: ChapterStreamEvent) => void, signal?: AbortSignal) {
  return runChapterRegeneration({ chapters: [chapters[0]], force: true, ai, bookTitle: '书', bookType: 'non-fiction', outputLanguage: 'zh', cacheCtx, store, onChapterStream, signal })
}

describe('流式只改呈现，不改落库', () => {
  it('带预览回调与不带：缓存键与值逐字节相同，结果相同', async () => {
    const plainStore = memStore()
    const plain = await regen(plainStore, streamingAI([LONG + META]).ai)
    const liveStore = memStore()
    const events: ChapterStreamEvent[] = []
    const live = await regen(liveStore, streamingAI([LONG + META]).ai, (e) => events.push(e))
    expect([...liveStore.m.entries()]).toEqual([...plainStore.m.entries()])
    expect(live.chapters).toEqual(plain.chapters)
    // 预览收到的是原始累积文本（含旁路），清洗交给界面
    expect(events.filter((e) => e.phase === 'generating').map((e) => ('text' in e ? e.text : ''))).toEqual([(LONG + META).slice(0, 5), (LONG + META).slice(0, 20), LONG + META])
  })

  it('质量闸触发定向重写：先发 rewriting 事件，最终仍按闸门挑选结果', async () => {
    const events: string[] = []
    const r = await regen(memStore(), streamingAI(['太短。' + META, LONG + META]).ai, (e) => events.push(e.phase))
    expect(events).toContain('rewriting')
    expect(events.indexOf('rewriting')).toBeGreaterThan(events.indexOf('generating'))
    expect(r.chapters[0].summary).toContain('这一章讲了很多内容')
  })

  it('中途取消：抛 AbortError，不写缓存', async () => {
    const store = memStore()
    const ctrl = new AbortController()
    await expect(
      regen(store, streamingAI([LONG + META]).ai, (e) => e.phase === 'generating' && ctrl.abort(), ctrl.signal)
    ).rejects.toThrow()
    expect(store.m.size).toBe(0)
  })

  it('缓存命中（带指示的同一请求再来一次）：不调用模型、没有预览事件', async () => {
    const store = memStore()
    const first = streamingAI([LONG + META])
    const run = (ai: PipelineAI, on?: (e: ChapterStreamEvent) => void) =>
      runChapterRegeneration({ chapters: [chapters[0]], instruction: '多讲例子', force: false, ai, bookTitle: '书', bookType: 'non-fiction', outputLanguage: 'zh', cacheCtx, store, onChapterStream: on })
    await run(first.ai)
    const second = streamingAI([LONG + META])
    const events: ChapterStreamEvent[] = []
    await run(second.ai, (e) => events.push(e))
    expect(second.seen).toHaveLength(0)
    expect(events).toEqual([])
  })
})

describe('整书 / 批量路径不传增量回调', () => {
  it('runBookPipeline 不传 onChapterStream 时，provider 选项里没有 onDelta / onRetry', async () => {
    const { ai, seen } = streamingAI([LONG + META])
    const cache = await createLocalPipelineCache(cacheCtx, memStore())
    await runBookPipeline({ chapters, mode: 'summary', ai, bookTitle: '书', bookType: 'non-fiction', outputLanguage: 'zh', cache, generateCharts: false })
    expect(seen.length).toBe(2)
    for (const o of seen) {
      expect(o).not.toHaveProperty('onDelta')
      expect(o).not.toHaveProperty('onRetry')
    }
  })
})

describe('regenPreview 状态', () => {
  it('生成 → 重试清空 → 重写清空 → 修复保持文字；结束后移除', () => {
    const sink = startRegenPreview('书A|甲', 'c5')
    const get = () => useRegenPreviewStore.getState().preview
    expect(get()).toEqual({ bookKey: '书A|甲', chapterId: 'c5', phase: 'generating', text: '' })
    sink.onChapterStream({ phase: 'generating', text: '第一段' })
    expect(get()).toMatchObject({ phase: 'generating', text: '第一段' })
    sink.onChapterStream({ phase: 'retrying', text: '' })
    expect(get()).toMatchObject({ phase: 'retrying', text: '' })
    sink.onChapterStream({ phase: 'rewriting', text: '' })
    expect(get()).toMatchObject({ phase: 'rewriting', text: '' })
    sink.onChapterStream({ phase: 'generating', text: '重写稿' })
    expect(get()).toMatchObject({ phase: 'rewriting', text: '重写稿' })
    sink.onChapterStream({ phase: 'repairing' })
    expect(get()).toMatchObject({ phase: 'repairing', text: '重写稿' })
    sink.end()
    expect(get()).toBeNull()
  })

  it('换书：同 id 的章不认领别的书的预览；换书时清掉旧书预览，旧书动作后续的增量也不再写入', () => {
    const sink = startRegenPreview('书A|甲', 'chapter-3')
    sink.onChapterStream({ phase: 'generating', text: 'A 书的新稿' })
    const get = () => useRegenPreviewStore.getState().preview
    // 面板按「书 + 章」认领：B 书的 chapter-3 看不到 A 书的预览
    expect(previewFor(get(), '书A|甲', 'chapter-3')?.text).toBe('A 书的新稿')
    expect(previewFor(get(), '书B|乙', 'chapter-3')).toBeNull()
    expect(previewFor(get(), null, 'chapter-3')).toBeNull()
    // 切到 B 书：A 的预览被清掉；同一本书重复绑定不清
    clearRegenPreviewExcept('书A|甲')
    expect(get()).not.toBeNull()
    clearRegenPreviewExcept('书B|乙')
    expect(get()).toBeNull()
    // A 的动作还在跑：即使再写进 store，B 书的面板也不认领；动作结束后不再写入
    sink.onChapterStream({ phase: 'rewriting', text: '' })
    expect(previewFor(get(), '书B|乙', 'chapter-3')).toBeNull()
    sink.end()
    expect(get()).toBeNull()
    sink.onChapterStream({ phase: 'retrying', text: '' })
    expect(get()).toBeNull()
  })

  it('旧书动作结束时不会清掉新书的预览', () => {
    const a = startRegenPreview('书A|甲', 'chapter-3')
    const b = startRegenPreview('书B|乙', 'chapter-3')
    a.end()
    expect(useRegenPreviewStore.getState().preview).toMatchObject({ bookKey: '书B|乙' })
    b.end()
    expect(useRegenPreviewStore.getState().preview).toBeNull()
  })
})
