import i18n from '@/i18n'
import { IDBFactory } from 'fake-indexeddb'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { RunEstimateNote, RunBudgetInput, RunBudgetPause } from '@/components/sections/RunEstimateNote'
import { createRunBudget } from '@/services/runBudget'
import { click, findButton, mount, typeInto, type Mounted } from '../uiTestUtils'

const language = i18n.language
beforeAll(async () => { await i18n.changeLanguage('zh') })
afterAll(async () => { await i18n.changeLanguage(language) })
let rendered: Mounted
afterEach(() => { rendered?.unmount(); vi.unstubAllGlobals() })

it('显示复用、读取警告和展开分项，未知价格不出现人民币金额', () => {
  rendered = mount(<RunEstimateNote selectedCount={24} excluded={null} estimate={{
    chapters: 24, chars: 2400, inputTokens: 670, outputTokens: 100, costRMB: null, costUSD: null,
    breakdown: {
      reusableChapterIds: Array.from({ length: 20 }, (_, i) => String(i)), warnings: ['local'],
      bodyTokens: 400, fixedTokens: 100, mergeTokens: 50, contextTokens: 0, chapterCalls: 6, mergeCalls: 1,
      chapterOutputTokens: 80,
      bookSteps: [{ kind: 'overall_summary', reused: false, calls: 1, inputTokens: 120, outputTokens: 20 }],
    },
  }} />)
  expect(rendered.container.textContent).not.toContain('¥')
  expect(rendered.container.textContent).toContain('本机缓存未能读取')
  expect(rendered.container.querySelector('summary')?.textContent).toContain('20 章可复用')
  click(rendered.container.querySelector('summary'))
  expect(rendered.container.querySelector('details')?.open).toBe(true)
  expect(rendered.container.textContent).toContain('固定提示词 100')
  expect(rendered.container.textContent).toContain('全书综述')
})

it.each(['locks', 'indexedDB', 'crypto'] as const)('缺少 %s 时不能填写上限，提示可不设限继续', missing => {
  vi.stubGlobal('navigator', missing === 'locks' ? {} : { locks: { request: vi.fn() } })
  vi.stubGlobal('indexedDB', missing === 'indexedDB' ? undefined : new IDBFactory())
  if (missing === 'crypto') vi.stubGlobal('crypto', {})
  rendered = mount(<RunBudgetInput pricingKnown onChange={vi.fn()} />)
  expect(rendered.container.querySelector('input')?.disabled).toBe(true)
  expect(rendered.container.textContent).toContain('无法安全保存')
  expect(rendered.container.textContent).toContain('不设限继续')
})

it('变更单位不沿用原金额，明确范围和超限可能', () => {
  vi.stubGlobal('navigator', { locks: { request: vi.fn() } })
  vi.stubGlobal('indexedDB', new IDBFactory())
  const onChange = vi.fn()
  rendered = mount(<RunBudgetInput pricingKnown={false} draft={{ unit: 'rmb', value: '10' }} onChange={onChange} />)
  const field = rendered.container.querySelector('input')!
  expect(field.value).toBe('')
  expect(field.getAttribute('aria-invalid')).toBe('true')
  expect(rendered.container.textContent).toContain('总额可能超过上限')
  expect(rendered.container.textContent).toContain('速读、自测和问书')
  typeInto(field, '3000')
  expect(onChange).toHaveBeenCalledWith({ unit: 'tokens', value: '3000' })
})

it('暂停后显示估扣、剩余章数，只有提高上限才能继续', async () => {
  const budget = createRunBudget({ unit: 'tokens', amount: 10 })
  const attempt = { inputTokens: 5, outputTokens: 4 }
  await budget.settle(await budget.beforeSend(attempt))
  await expect(budget.beforeSend(attempt)).rejects.toThrow()
  const onContinue = vi.fn()
  const onFinish = vi.fn()
  rendered = mount(<RunBudgetPause state={budget.snapshot()} remaining={3} onContinue={onContinue} onFinish={onFinish} />)
  expect(rendered.container.textContent).toContain('3 章待处理')
  expect(rendered.container.textContent).toContain('按预留估扣 9 tokens')
  const field = rendered.container.querySelector('input')!
  typeInto(field, '10')
  expect(findButton('提高上限并继续')?.disabled).toBe(true)
  typeInto(field, '20')
  click(findButton('提高上限并继续'))
  expect(onContinue).toHaveBeenCalledWith(20)
  click(findButton('就此结束'))
  expect(onFinish).toHaveBeenCalledOnce()
})
