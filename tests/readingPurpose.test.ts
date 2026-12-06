import 'fake-indexeddb/auto'
import { describe, it, expect, vi } from 'vitest'

vi.mock('../src/services/autoSyncService', () => ({ autoSyncService: {} }))
vi.mock('../src/services/webdavService', () => ({ webdavService: {} }))
vi.mock('../src/stores/configStore', () => ({
  useConfigStore: { getState: () => ({ webdavConfig: { enabled: false } }) },
}))

import { CacheService } from '../src/services/cacheService'
import { buildEntryKey, sha256Hex } from '../src/services/pipeline/cacheKeys'
import { createLocalPipelineCache, resolvePromptTemplates } from '../src/services/pipeline/persistence'
import { getNonFictionChapterSummaryPrompt } from '../src/services/prompts'
import { expandRichGuide } from '../src/services/prompts/richGuide'
import {
  READING_PURPOSE_IDS,
  applyChapterExtra,
  composeChapterExtra,
  legacyReplaceTemplate,
  purposeInstruction,
} from '../src/services/prompts/readingPurpose'

let seq = 0
const freshStore = () => new CacheService({ dbName: `reading-purpose-${++seq}` })
const ch = { id: 'chapter-1', title: '第一章', content: '正文'.repeat(80) }
const base = {
  bookId: 'book1',
  modelId: 'openai:gpt-4o',
  outputLanguage: 'zh' as const,
  bookType: 'non-fiction' as const,
  promptConfig: null,
}

describe('补充提示词附加而不替换（1.1 / 1.2）', () => {
  it('没有补充说明时模板逐字节不变（空 / 空白 / undefined）', () => {
    const tpl = getNonFictionChapterSummaryPrompt()
    for (const extra of [undefined, '', '   \n']) {
      expect(applyChapterExtra(tpl, extra)).toBe(tpl)
      expect(resolvePromptTemplates(null, 'non-fiction', extra).summary).toBe(expandRichGuide(tpl))
    }
    expect(composeChapterExtra('none', '  ')).toBe('')
  })

  it('有补充说明：缓存键文本 = 默认模板在前、说明在后，仍含旁路要求', () => {
    const text = resolvePromptTemplates(null, 'non-fiction', '侧重管理实践').summary
    expect(text.startsWith(expandRichGuide(getNonFictionChapterSummaryPrompt()))).toBe(true)
    expect(text.endsWith('侧重管理实践')).toBe(true)
    expect(text).toContain('juhua:meta')
  })

  it('预设在前、自定义在后；各预设有非空说明', () => {
    for (const id of READING_PURPOSE_IDS) expect(purposeInstruction(id).length).toBeGreaterThan(20)
    const extra = composeChapterExtra('action', '多讲案例')
    expect(extra.indexOf(purposeInstruction('action'))).toBe(0)
    expect(extra.endsWith('多讲案例')).toBe(true)
  })
})

describe('迁移：旧「替换」语义的缓存键（1.3）', () => {
  const legacyKey = async (custom: string) =>
    buildEntryKey('book1', 'summary', ch.id, [
      await sha256Hex(`${ch.title}\n${ch.content}`),
      base.modelId,
      await sha256Hex(expandRichGuide(custom)),
      'zh',
      'non-fiction',
    ])

  it('旧键命中即用，并补写新键', async () => {
    const store = freshStore()
    await store.set(await legacyKey('侧重管理实践'), '旧结果')
    const cache = (await createLocalPipelineCache({ ...base, customPrompt: '侧重管理实践' }, store))!
    expect(await cache.getChapter('summary', ch)).toBe('旧结果')
    // 补写后：删掉旧键，新键仍可读
    await store.delete(await legacyKey('侧重管理实践'))
    expect(await cache.getChapter('summary', ch)).toBe('旧结果')
  })

  it('选了预设时不按旧键兜底；换预设 / 换说明互不命中', async () => {
    const store = freshStore()
    await store.set(await legacyKey('侧重管理实践'), '旧结果')
    const withPurpose = (await createLocalPipelineCache({ ...base, customPrompt: '侧重管理实践', readingPurpose: 'skim' }, store))!
    expect(await withPurpose.getChapter('summary', ch)).toBeNull()
    await withPurpose.setChapter('summary', ch, '速览结果')
    const other = (await createLocalPipelineCache({ ...base, customPrompt: '侧重管理实践', readingPurpose: 'argument' }, store))!
    expect(await other.getChapter('summary', ch)).toBeNull()
    expect(await withPurpose.getChapter('summary', ch)).toBe('速览结果')
  })

  it('没有补充说明：无旧键可查，键与上线前一致', async () => {
    expect(legacyReplaceTemplate('none', '')).toBeNull()
    expect(legacyReplaceTemplate('skim', '补充')).toBeNull()
    expect(legacyReplaceTemplate('none', '补充')).toBe('补充')
    const store = freshStore()
    const key = await buildEntryKey('book1', 'summary', ch.id, [
      await sha256Hex(`${ch.title}\n${ch.content}`),
      base.modelId,
      await sha256Hex(expandRichGuide(getNonFictionChapterSummaryPrompt())),
      'zh',
      'non-fiction',
    ])
    await store.set(key, '原有缓存')
    const cache = (await createLocalPipelineCache({ ...base, customPrompt: '' }, store))!
    expect(await cache.getChapter('summary', ch)).toBe('原有缓存')
  })
})
