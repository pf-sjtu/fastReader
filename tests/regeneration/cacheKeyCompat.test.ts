/**
 * 回归（任务 1.2）：不带指示时章节缓存键与本变更前逐字相同——按变更前的公式独立算出旧键，再与新代码写入的键比对。
 * 旧公式：buildEntryKey(书 id, 'summary', 章 id, [sha256(标题\n正文), 模型, sha256(展开指南(模板 + 附加说明)), 语言, 书籍类型])
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('../../src/services/webdavService', () => ({ webdavService: {} }))
vi.mock('../../src/stores/configStore', () => ({
  useConfigStore: { getState: () => ({ webdavConfig: { enabled: false, syncPath: '/fr' } }) },
}))

import { buildEntryKey, sha256Hex } from '../../src/services/pipeline/cacheKeys'
import { createLocalPipelineCache, type LocalCacheContext } from '../../src/services/pipeline/persistence'
import { getFictionChapterSummaryPrompt, getNonFictionChapterSummaryPrompt } from '../../src/services/prompts'
import { expandRichGuide } from '../../src/services/prompts/richGuide'
import { applyChapterExtra, composeChapterExtra } from '../../src/services/prompts/readingPurpose'
import { MAX_INSTRUCTION_CHARS, normalizeInstruction, withInstruction } from '../../src/services/regeneration/instruction'
import { memStore } from './helpers'

const ch = { id: 'chapter-2', title: '第二章', content: '正文'.repeat(120) }

async function legacyKey(ctx: LocalCacheContext): Promise<string> {
  const base = ctx.bookType === 'fiction' ? getFictionChapterSummaryPrompt() : getNonFictionChapterSummaryPrompt()
  const promptHash = await sha256Hex(expandRichGuide(applyChapterExtra(base, composeChapterExtra(ctx.readingPurpose, ctx.customPrompt))))
  return buildEntryKey(ctx.bookId, 'summary', ch.id, [await sha256Hex(`${ch.title}\n${ch.content}`), ctx.modelId, promptHash, ctx.outputLanguage, ctx.bookType])
}

async function writtenKey(ctx: LocalCacheContext): Promise<string> {
  const store = memStore()
  const cache = (await createLocalPipelineCache(ctx, store))!
  await cache.setChapter('summary', ch, 'x')
  return [...store.m.keys()][0]
}

const base: LocalCacheContext = { bookId: 'b1', modelId: 'openai:m', outputLanguage: 'zh', bookType: 'non-fiction', promptConfig: null }

describe('不带指示：章节缓存键与变更前逐字相同', () => {
  const variants: Array<[string, Partial<LocalCacheContext>]> = [
    ['默认', {}],
    ['小说', { bookType: 'fiction' }],
    ['阅读目的 + 补充提示词', { readingPurpose: 'argument', customPrompt: '多举例' }],
    ['只填补充提示词', { customPrompt: '侧重方法' }],
  ]
  for (const [name, over] of variants) {
    it(name, async () => {
      const ctx = { ...base, ...over }
      const legacy = await legacyKey(ctx)
      expect(await writtenKey(ctx)).toBe(legacy)
      // 空指示 / 纯空白指示同样不改变键
      expect(await writtenKey({ ...ctx, instruction: '' })).toBe(legacy)
      expect(await writtenKey({ ...ctx, instruction: '   ' })).toBe(legacy)
      // 非空指示：只有这一键变化
      expect(await writtenKey({ ...ctx, instruction: '更详细' })).not.toBe(legacy)
    })
  }

  it('相同指示（规范化后）落在同一键；不同指示不同键', async () => {
    const a = await writtenKey({ ...base, instruction: '更详细' })
    expect(await writtenKey({ ...base, instruction: '  更详细 ' })).toBe(a)
    expect(await writtenKey({ ...base, instruction: '侧重论证' })).not.toBe(a)
  })

  it('带指示时不查旧语义（补充提示词整个替换模板）的键，不会把旧结果冒充成按指示重写', async () => {
    const store = memStore()
    const legacyCtx = { ...base, customPrompt: '侧重方法' }
    // 旧语义下的条目：模板 = 补充提示词本身
    const legacyHash = await sha256Hex(expandRichGuide('侧重方法'))
    store.m.set(
      await buildEntryKey('b1', 'summary', ch.id, [await sha256Hex(`${ch.title}\n${ch.content}`), 'openai:m', legacyHash, 'zh', 'non-fiction']),
      '旧结果'
    )
    const plain = (await createLocalPipelineCache(legacyCtx, store))!
    expect(await plain.getChapter('summary', ch)).toBe('旧结果')
    const hinted = (await createLocalPipelineCache({ ...legacyCtx, instruction: '更详细' }, store))!
    expect(await hinted.getChapter('summary', ch)).toBeNull()
  })

  it('钉选优先于按键查缓存，且只作用于章节总结', async () => {
    const store = memStore()
    const cache = (await createLocalPipelineCache({ ...base, pins: (c) => (c.id === ch.id ? '采用版' : null) }, store))!
    await cache.setChapter('summary', ch, '默认版')
    expect(await cache.getChapter('summary', ch)).toBe('采用版')
    expect(await cache.getChapter('mindmap', ch)).toBeNull()
  })
})

describe('指示规范化', () => {
  it('折叠空白、截到上限；空指示原样返回附加说明', () => {
    expect(normalizeInstruction('  更 \n 详细 ')).toBe('更 详细')
    expect(normalizeInstruction('字'.repeat(300))).toHaveLength(MAX_INSTRUCTION_CHARS)
    expect(withInstruction('目的', '')).toBe('目的')
    expect(withInstruction('', '更详细')).toBe('更详细')
    expect(withInstruction('目的', '更详细')).toBe('目的\n\n更详细')
  })
})
