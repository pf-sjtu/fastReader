/**
 * 真实 YAML 模板 × AIService 全部生成方法：渲染后不含 {{，标题与正文各恰好一次
 * 维度：prompt 类型 × v2/v3 × zh/en（mock 仅在 provider 边界）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { providerMock, warn } = vi.hoisted(() => ({
  providerMock: { generateContent: vi.fn(), testConnection: vi.fn() },
  warn: vi.fn(),
}))
vi.mock('../src/services/ai/factory', () => ({ createAIProvider: vi.fn(() => providerMock) }))
vi.mock('../src/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() },
}))

import { AIService } from '../src/services/ai/aiService'
import { loadPromptConfig } from '../src/services/prompts/config/promptLoader'

const cfg = { provider: 'openai' as const, apiKey: 'k', apiUrl: 'https://x/v1', model: 'm', temperature: 0.1 }
const TITLE = 'TITLE_MARK_甲'
const BODY = `BODY_MARK_乙${'正文'.repeat(80)}`
const BOOK = 'BOOK_MARK_丙'
const CONN = 'CONN_MARK_丁'
const OVERALL = 'OVERALL_MARK_戊'
const chapters = [
  { id: '1', title: 'CH1_MARK', content: 'c', summary: 'SUM1_MARK' },
  { id: '2', title: 'CH2_MARK', content: 'c', summary: 'SUM2_MARK' },
]

const count = (s: string, sub: string) => s.split(sub).length - 1
function lastRequest(): { prompt: string; systemPrompt: string } {
  const calls = providerMock.generateContent.mock.calls
  return calls[calls.length - 1][0]
}

type Case = {
  name: string
  run: (s: AIService, lang: 'zh' | 'en') => Promise<unknown>
  once: string[]
}
const cases: Case[] = [
  { name: 'chapterSummary.fiction', run: (s, l) => s.summarizeChapter(TITLE, BODY, 'fiction', l), once: [TITLE, BODY] },
  { name: 'chapterSummary.nonFiction', run: (s, l) => s.summarizeChapter(TITLE, BODY, 'non-fiction', l), once: [TITLE, BODY] },
  { name: 'connectionAnalysis', run: (s, l) => s.analyzeConnections(chapters, l), once: ['CH1_MARK', 'SUM1_MARK', 'SUM2_MARK'] },
  { name: 'overallSummary', run: (s, l) => s.generateOverallSummary(BOOK, chapters, CONN, l), once: [BOOK, 'SUM1_MARK', 'SUM2_MARK', CONN] },
  { name: 'keyCharts', run: (s, l) => s.generateKeyCharts(BOOK, chapters, CONN, OVERALL, l).catch(() => null), once: [BOOK, 'SUM1_MARK', CONN, OVERALL] },
  { name: 'mindmap.chapter', run: (s, l) => s.generateChapterMindMap(TITLE, BODY, l), once: [TITLE, BODY] },
  { name: 'mindmap.arrow', run: (s, l) => s.generateMindMapArrows(chapters, l), once: ['CH1_MARK', 'SUM1_MARK', 'SUM2_MARK'] },
  { name: 'mindmap.combined', run: (s, l) => s.generateCombinedMindMap(BOOK, chapters, l), once: [BOOK, 'SUM1_MARK', 'SUM2_MARK'] },
]

describe.each(['v2', 'v3'] as const)('真实 YAML %s', (version) => {
  beforeEach(() => {
    vi.clearAllMocks()
    providerMock.generateContent.mockResolvedValue({ content: '{}' })
  })

  describe.each(['zh', 'en'] as const)('%s', (lang) => {
    it.each(cases)('$name：无残留占位符，标题/正文各一次', async ({ run, once }) => {
      const service = new AIService(cfg, () => loadPromptConfig(version))
      await run(service, lang)
      const { prompt, systemPrompt } = lastRequest()
      expect(prompt).not.toContain('{{')
      for (const mark of once) expect(count(prompt, mark)).toBe(1)
      expect(systemPrompt).toBe(lang === 'zh' ? '请用中文回复。' : 'Please respond in English.')
      expect(warn).not.toHaveBeenCalled()
    })
  })

  it('YAML 模板实际引用的占位符与代码传入的变量名一一对应', () => {
    const c = loadPromptConfig(version)
    const names = (t: string) => [...new Set([...t.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]))].sort()
    // v3 章节模板多了 {{richBlocksGuide}}（代码在 aiService 里预展开）
    const chapterNames = version === 'v3' ? ['content', 'richBlocksGuide', 'title'] : ['content', 'title']
    expect(names(c.chapterSummary.fiction)).toEqual(chapterNames)
    expect(names(c.chapterSummary.nonFiction)).toEqual(chapterNames)
    expect(names(c.connectionAnalysis)).toEqual(['chapterSummaries'])
    expect(names(c.overallSummary)).toEqual(['bookTitle', 'chapterInfo', 'connections'])
    expect(names(c.mindmap.chapter)).toEqual([])
    expect(names(c.mindmap.arrow)).toEqual([])
    expect(names(c.mindmap.combined)).toEqual([])
  })
})

describe('占位符替换后的结构', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    providerMock.generateContent.mockResolvedValue({ content: 'ok' })
  })

  it('声明 v1 时回退默认版本：标题/正文仍落在模板占位处，不追加「章节内容:」段', async () => {
    // v1 模板已删除，历史入参按默认版本（v3）处理
    await new AIService(cfg, () => loadPromptConfig('v1')).summarizeChapter(TITLE, BODY, 'non-fiction', 'zh')
    const { prompt } = lastRequest()
    expect(prompt).toContain(`章节标题：${TITLE}`)
    expect(prompt).not.toContain('章节内容:\n')
    expect(prompt).not.toContain('{{')
    expect(prompt.split(BODY).length - 1).toBe(1)
  })

  it('v1 全书总结：书名进《》，不再追加「书名:」段', async () => {
    await new AIService(cfg, () => loadPromptConfig('v1')).generateOverallSummary(BOOK, chapters, CONN, 'zh')
    const { prompt } = lastRequest()
    expect(prompt).toContain(`《${BOOK}》`)
    expect(prompt).not.toContain('书名:')
  })

  // add-reading-purpose：第 5 参是「附加说明」，接在默认模板之后，不再整体替换模板
  it('补充说明附加在默认模板之后：默认模板仍在、正文只发一次、说明在最后', async () => {
    await new AIService(cfg).summarizeChapter('标题', BODY, 'fiction', 'zh', '自定义')
    const { prompt } = lastRequest()
    await new AIService(cfg).summarizeChapter('标题', BODY, 'fiction', 'zh')
    const plain = lastRequest().prompt
    expect(prompt.startsWith(plain.slice(0, 40))).toBe(true)
    expect(count(prompt, BODY)).toBe(1)
    expect(prompt.trimEnd().endsWith('自定义')).toBe(true)
  })

  it('补充说明里写了占位符：不得再展开（正文只发一次，不重复计费）', async () => {
    await new AIService(cfg).summarizeChapter('标题', BODY, 'fiction', 'zh', '{{foo}} {{content}}')
    const { prompt } = lastRequest()
    expect(count(prompt, BODY)).toBe(1)
  })
})
