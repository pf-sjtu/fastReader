import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import { beforeEach, afterEach, vi } from 'vitest'
import { splitPlainText } from '@/services/pipeline/plainText'
import { createRunRecord, digestRunConfig, type RunRecordInput } from '@/services/runRecovery/record'
import { clearRun, readRun } from '@/services/runRecovery/store'

export const md = '# 相同\n原文片段\n# 相同\n原文片段\n# 末章\n尾部'
export const extraction = {
  useSmartDetection: false, skipNonEssentialChapters: true, maxSubChapterDepth: 0,
  chapterNamingMode: 'auto', chapterDetectionMode: 'epub-toc', epubTocDepth: 1, epubTocRestructure: true,
} as const

export async function fixture(overrides: Partial<RunRecordInput> = {}) {
  return createRunRecord({
    title: '测试书', file: new File([md], '书.md'), chapters: splitPlainText(md, '书'),
    selectedIds: new Set(['2', '3']), mode: 'summary', purpose: 'critique', extra: '标出处',
    extractionVersion: null, extraction, budget: null, config: await digestRunConfig('模型', '模板', '参数'),
    ...overrides,
  })
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  const held = new Set<string>()
  const request = vi.fn(async (name, options, callback) => {
    if (held.has(name) && options.ifAvailable) return callback(null)
    held.add(name)
    try { return await callback({ name }) } finally { held.delete(name) }
  })
  Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true })
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'locks')
  const current = await readRun()
  if (current) await clearRun(current.id)
})
