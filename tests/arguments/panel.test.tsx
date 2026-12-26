import 'fake-indexeddb/auto'
import { clear } from 'idb-keyval'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import i18n from '@/i18n'
import { ArgumentPanel } from '@/components/arguments/ArgumentPanel'
import { ArgumentCards } from '@/components/arguments/ArgumentCards'
import * as figures from '@/components/arguments/ArgumentFigure'
import { openStore } from '@/services/localData/storage'
import { useAIConfigStore } from '@/stores/ai-config'
import { useUsageStore } from '@/stores/usage'
import { applyDepth } from '@/study/depth'
import { useStudyStore } from '@/study/studyStore'
import { generateArguments, prepareArguments, InvalidArguments } from '@/study/arguments/run'
import { readArguments } from '@/study/arguments/persistence'
import type { AIProviderConfig } from '@/types/ai'
import * as reveal from '@/components/workspace/bookSearchReveal'
import { click, findButton, flush, mount, typeInto, waitFor, type Mounted } from '../uiTestUtils'
import { book, card, claim, counter, emptyNovel, fiction, item, repeated, repeatedCards } from './fixtures'

const ai: AIProviderConfig = {
  provider: 'openai', providerId: 'probe-analysis', apiUrl: 'https://example.invalid/v1',
  hasCredentials: true, model: 'argument-fixture', temperature: 0,
}
const oldAI = useAIConfigStore.getState().aiConfig
const oldDepth = useStudyStore.getState().depth
const nav = { onJumpChapter: vi.fn(), onClose: vi.fn() }
const plan = prepareArguments(repeated, ai, 'zh')
const limit = { unit: 'tokens' as const, amount: plan.tokens }
const response = (output: unknown = { cards: repeatedCards }, finish_reason = 'stop') => Response.json({
  choices: [{ message: { content: JSON.stringify(output) }, finish_reason }],
  usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
})
const send = vi.fn(async () => response())
let mounted: Mounted | undefined

beforeEach(async () => {
  await i18n.changeLanguage('zh')
  await clear(openStore('juhua-arguments'))
  useAIConfigStore.setState({ aiConfig: ai })
  vi.spyOn(useUsageStore.getState(), 'recordCall').mockImplementation(() => {})
  vi.stubGlobal('fetch', send)
})
afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  useAIConfigStore.setState({ aiConfig: oldAI })
  useStudyStore.setState({ depth: oldDepth })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('论证模型、预算和独立存档', () => {
  it('不发送富内容、旁路、综述或原文，模型、语言和输入有序指纹独立', () => {
    const sample = book('总结\n```mermaid\ngraph TD; X --> Y\n```\n<!--juhua:meta-->\n{"oneLiner":"旁路内容"}')
    sample.chapters[0].content = '原文内容'
    const prepared = prepareArguments(sample, ai, 'zh')
    expect(prepared.prompt).not.toMatch(/graph TD|旁路内容|不发送全书综述|原文内容/)
    expect(prepared.cost).toBeNull()
    expect(prepareArguments(sample, { ...ai, model: 'gpt-4o' }, 'zh').cost).toBeGreaterThan(0)
    expect(prepareArguments(repeated, { ...ai, providerId: 'other' }, 'zh').key).not.toBe(plan.key)
    expect(prepareArguments(repeated, ai, 'en').key).not.toBe(plan.key)
    expect(prepareArguments({ ...repeated, chapters: [...repeated.chapters].reverse() }, ai, 'zh').key).not.toBe(plan.key)
    expect(prepareArguments(repeated, { ...ai, contextWindow: 100 }, 'zh').issue).toBe('overBudget')
    expect(prepareArguments(repeated, { ...ai, provider: 'anthropic', contextWindow: 8192 }, 'zh').issue).toBe('overBudget')
    expect(prepareArguments(book(''), ai, 'zh').issue).toBe('noChapters')
    expect(prepareArguments(repeated, { ...ai, hasCredentials: false }, 'zh').issue).toBe('noModel')
    expect(send).not.toHaveBeenCalled()
  })

  it('预算不足零发送，结构、片段或截断错误保留旧存档且不追加请求', async () => {
    const signal = new AbortController().signal
    await expect(generateArguments(plan, { ...limit, amount: limit.amount - 1 }, signal)).rejects.toThrow()
    expect(send).not.toHaveBeenCalled()
    const { artifact, stored } = await generateArguments(plan, limit, signal)
    expect(stored).toBe(true)
    expect(useUsageStore.getState().recordCall).toHaveBeenCalledWith(expect.objectContaining({ total: 16, title: repeated.title }))
    const wrong = response({ cards: [card(1, [item(1, counter, 'counter')])] })
    for (const invalid of [response({}), wrong, response(emptyNovel, 'length')]) {
      send.mockResolvedValueOnce(invalid)
      await expect(generateArguments(plan, limit, signal)).rejects.toBeInstanceOf(InvalidArguments)
      expect(await readArguments(plan)).toEqual(artifact)
    }
    expect(send).toHaveBeenCalledTimes(4)
    const novel = prepareArguments(fiction, ai, 'zh')
    expect(await readArguments(novel)).toEqual(artifact)
    send.mockResolvedValueOnce(response(emptyNovel))
    await generateArguments(novel, { ...limit, amount: novel.tokens }, signal)
    expect((await readArguments(novel))?.cards).toEqual([])
    expect(await readArguments(plan)).toEqual(artifact)
  })

  it('已知价格按人民币预留，参数降级同样受本轮预算约束', async () => {
    const priced = prepareArguments(repeated, { ...ai, model: 'gpt-4o' }, 'zh')
    const signal = new AbortController().signal
    send.mockResolvedValueOnce(new Response("Unsupported parameter: 'temperature'", { status: 400 }))
    await expect(generateArguments(priced, { unit: 'rmb', amount: priced.cost! }, signal)).rejects.toThrow()
    expect(send).toHaveBeenCalledTimes(1)
    expect(await readArguments(priced)).toBeNull()
    const { stored } = await generateArguments(priced, { unit: 'rmb', amount: priced.cost! }, signal)
    expect(stored).toBe(true)
  })

  it('假设、边界与推断分别标注，推断只展示为模型解读', async () => {
    const inference = { ...item(1, claim, 'inference'), text: '这是额外推断' }
    send.mockResolvedValueOnce(response({ cards: [card(1, [
      item(1, claim, 'assumption'), item(1, claim, 'boundary'), inference,
    ])] }))
    const { artifact } = await generateArguments(plan, limit, new AbortController().signal)
    mounted = mount(<ArgumentCards chapters={plan.chapters} result={artifact} zh {...nav} />)
    const sections = [...mounted.container.querySelectorAll('section')]
    expect(sections.map(s => s.querySelector('h4')?.textContent)).toEqual(['主张出处', '假设', '适用边界', '模型推断（非作者原话）'])
    expect(sections.at(-1)?.textContent).toContain(inference.text)
    expect(sections.slice(0, -1).some(s => s.textContent?.includes(inference.text))).toBe(false)
  })

  it('已取消的请求返回也不写入任何结果', async () => {
    const controller = new AbortController()
    send.mockImplementationOnce(async () => { controller.abort(); return response() })
    await expect(generateArguments(plan, limit, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(await readArguments(plan)).toBeNull()
  })

  it('显式确认以前零发送，展示全部出处，改章标过期且不刷新', async () => {
    mounted = mount(<ArgumentPanel bookSummary={repeated} {...nav} />)
    await waitFor(() => expect(findButton('分析全书论证')).toBeTruthy())
    click(findButton('分析全书论证'))
    expect(mounted.container.textContent).toContain(ai.model)
    const input = mounted.container.querySelector('input')!
    typeInto(input, '1')
    expect(findButton('确认模型和预算并分析')?.disabled).toBe(true)
    click(findButton('取消'))
    click(findButton('分析全书论证'))
    expect(send).not.toHaveBeenCalled()
    click(findButton('确认模型和预算并分析'))
    await waitFor(() => expect(mounted?.container.querySelectorAll('article')).toHaveLength(1))
    expect(mounted.container.querySelectorAll('article button')).toHaveLength(5)
    expect(mounted.container.textContent).toContain(counter)
    expect(findButton('看原文')).toBeUndefined()
    mounted.rerender(<ArgumentPanel bookSummary={book(claim, '更新后', claim + '\n' + counter)} {...nav} />)
    await waitFor(() => expect(mounted?.container.textContent).toContain('已过期'))
    expect(mounted.container.querySelectorAll('article button')).toHaveLength(3)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it.each(['points', 'oneliner'] as const)('从 %s 查看仅全文含有的反驳，切回全文后定位段落', async depth => {
    const preference = localStorage.getItem('juhua.study.depth')
    useStudyStore.setState({ depth })
    const info = vi.spyOn(toast, 'info').mockReturnValue('notice')
    const scroll = vi.fn()
    const target = repeated.chapters[2]
    function Summary() {
      const current = useStudyStore(s => s.depth)
      const [shown] = applyDepth([target], { version: 1, chapters: [{
        chapterId: target.id, chapterTitle: target.title, oneLiner: '速读', points: ['节选'], terms: [],
      }] }, current, { terms: '术语' })
      return <div id={'chapter-summary-' + target.id} className="markdown-card-content">
        {shown.summary?.split('\n').map((line, index) => (
          <p key={index} ref={el => { if (el) el.scrollIntoView = scroll }}>{line}</p>
        ))}
      </div>
    }
    const { bookKey, key, sources, template, model } = plan
    const result = { bookKey, key, sources, template, model, cards: repeatedCards }
    mounted = mount(<><Summary /><ArgumentCards chapters={plan.chapters} result={result} zh {...nav} /></>)
    const summary = mounted.container.querySelector('.markdown-card-content')!
    expect(summary.textContent).not.toContain(counter)
    click(findButton(/看总结 · 章节3 · 第2段/))
    expect(useStudyStore.getState().depth).toBe('full')
    expect(localStorage.getItem('juhua.study.depth')).toBe(preference)
    expect(nav.onJumpChapter).toHaveBeenCalledWith(target.id)
    await waitFor(() => expect(document.activeElement?.textContent).toBe(counter))
    expect(scroll).toHaveBeenCalled()
    expect(info).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('全文中仍未定位到片段时回到目标章并提示', async () => {
    const info = vi.spyOn(toast, 'info').mockReturnValue('notice')
    const scroll = vi.fn()
    vi.spyOn(reveal, 'revealSummaryHit').mockResolvedValue(false)
    const { bookKey, key, sources, template, model } = plan
    const result = { bookKey, key, sources, template, model, cards: repeatedCards }
    mounted = mount(<>
      <div id="chapter-summary-cloud-2" ref={el => { if (el) el.scrollIntoView = scroll }} />
      <ArgumentCards chapters={plan.chapters} result={result} zh {...nav} />
    </>)
    click(findButton(/看总结 · 章节3 · 第2段/))
    await flush()
    expect(scroll).toHaveBeenCalled()
    expect(info).toHaveBeenCalledWith(i18n.t('search.jumpMissed'))
  })

  it('图表异常时卡片与跳转保留，先关闭面板再定位原文或总结', async () => {
    const { artifact } = await generateArguments(plan, limit, new AbortController().signal)
    vi.spyOn(figures, 'ArgumentFigure').mockImplementation(() => { throw new Error('chart failure') })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const highlight = vi.spyOn(reveal, 'revealSummaryHit').mockResolvedValue(true)
    const trace = {
      sourceState: { status: 'ready' as const }, sources: [{ title: '章', content: counter, id: 'original-3' }],
      mappings: [{ resultId: 'cloud-2', sourceId: 'original-3', level: 'hash' as const }],
      readChapter: vi.fn(), jumpToSource: vi.fn(),
    }
    mounted = mount(<ArgumentCards chapters={plan.chapters} result={artifact} zh trace={trace} {...nav} />)
    await flush()
    expect(mounted.container.textContent).toContain('图表无法显示')
    expect(mounted.container.querySelectorAll('article button')).toHaveLength(6)
    click(findButton('看原文'))
    expect(trace.jumpToSource).toHaveBeenCalledWith(expect.objectContaining({ chapter: 'original-3', quote: counter }))
    expect(nav.onClose.mock.invocationCallOrder[0]).toBeLessThan(trace.jumpToSource.mock.invocationCallOrder[0])
    click(findButton(/看总结 · 章节3 · 第2段/))
    expect(highlight).toHaveBeenCalledWith(expect.objectContaining({ chapterId: 'cloud-2', text: counter }))
    expect(nav.onClose.mock.invocationCallOrder[1]).toBeLessThan(nav.onJumpChapter.mock.invocationCallOrder[0])
  })
})
