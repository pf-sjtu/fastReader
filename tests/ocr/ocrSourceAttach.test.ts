/**
 * 从书库 / 历史打开已识别过的扫描书：后台补原文时，当前模型覆盖全书就自动套用缓存的识别补丁（零调用）；
 * 没覆盖时原因标「扫描件，需在上传卡片识别」，而不是笼统的「提取失败」。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, createElement } from 'react'
import { mount } from '../uiTestUtils'

const { downloadFileAsFile } = vi.hoisted(() => ({ downloadFileAsFile: vi.fn() }))
vi.mock('@/services/webdavService', () => ({
  webdavService: { isInitialized: () => true, initialize: vi.fn(), downloadFileAsFile },
}))

import { useSourceFetch } from '@/hooks/useSourceFetch'
import { createGenerationCounter } from '@/utils/runGuard'
import { cachedOcrPatch, type OpenOcrDeps } from '@/services/ocr/openForFile'
import { addPage, emptyOcrBook } from '@/services/ocr/ocrBook'
import { ocrPromptHash } from '@/services/ocr/prompt'
import { RENDER_PROFILE } from '@/services/ocr/renderPage'
import { bookIdentity } from '@/services/pipeline/cacheKeys'
import type { PDFDocumentProxy } from 'pdfjs-dist'

const scanned = new File([new Uint8Array(4096).fill(3)], '扫描书.pdf', { type: 'application/pdf' })

beforeEach(() => {
  downloadFileAsFile.mockReset()
  downloadFileAsFile.mockResolvedValue({ success: true, data: scanned })
})

function setup(opts: {
  outcome: { scanned?: boolean } | void
  patch: ReadonlyMap<number, string> | null
}) {
  const extractChapters = vi.fn(async () => opts.outcome)
  const extractWithOcr = vi.fn(async () => {})
  const loadOcrPatch = vi.fn(async () => opts.patch)
  const result = { current: null as unknown as ReturnType<typeof useSourceFetch> }
  function Probe() {
    result.current = useSourceFetch({
      generationRef: { current: createGenerationCounter() },
      setFile: vi.fn(),
      extractChapters,
      extractWithOcr,
      loadOcrPatch,
      hasChapters: false,
      extracting: false,
    })
    return null
  }
  mount(createElement(Probe))
  return { result, extractChapters, extractWithOcr, loadOcrPatch }
}

describe('后台补原文：扫描件', () => {
  it('当前模型已识别全书 → 自动带补丁重新提取', async () => {
    const patch = new Map([[1, '第一页'], [2, '第二页']])
    const h = setup({ outcome: { scanned: true }, patch })
    await act(() => h.result.current.fetchSource('/EBook/扫描书.pdf'))
    expect(h.loadOcrPatch).toHaveBeenCalledWith(scanned)
    expect(h.extractWithOcr).toHaveBeenCalledWith(patch, scanned)
    // 补丁提取之后由 extractedChapters 决定是否就绪；这里没有章节，落到通用的 extract-failed 而不是扫描件原因
    expect(h.result.current.sourceState).toEqual({ status: 'unavailable', reason: 'extract-failed' })
  })

  it('没有识别结果 → 原因为 scanned-needs-ocr，不发识别请求', async () => {
    const h = setup({ outcome: { scanned: true }, patch: null })
    await act(() => h.result.current.fetchSource('/EBook/扫描书.pdf'))
    expect(h.extractWithOcr).not.toHaveBeenCalled()
    expect(h.result.current.sourceState).toEqual({ status: 'unavailable', reason: 'scanned-needs-ocr' })
  })

  it('普通书（不是扫描件）不去查识别缓存', async () => {
    const h = setup({ outcome: undefined, patch: null })
    await act(() => h.result.current.fetchSource('/EBook/普通书.pdf'))
    expect(h.loadOcrPatch).not.toHaveBeenCalled()
    expect(h.extractWithOcr).not.toHaveBeenCalled()
  })
})

describe('cachedOcrPatch：零调用地取已缓存的识别结果', () => {
  const MODEL = 'vision-a'
  function deps(book: ReturnType<typeof emptyOcrBook> | null, fp: string, pages = 2): OpenOcrDeps {
    const pdf = {
      numPages: pages,
      getMetadata: async () => ({ info: { Title: '扫描书', Author: '某作者' } }),
      destroy: vi.fn(async () => {}),
    } as unknown as PDFDocumentProxy
    return {
      openPdf: async () => pdf,
      local: { get: async (k) => (k === fp ? book : null), set: async () => {} },
      ctxFor: () => null,
    }
  }

  it('当前键覆盖全部页 → 返回补丁；缺页或换了模型 → null', async () => {
    const fp = await bookIdentity(scanned)
    const key = { model: MODEL, promptHash: await ocrPromptHash(), profile: RENDER_PROFILE }
    const full = addPage(addPage(emptyOcrBook(), 1, { ...key, text: '一', at: 1 }), 2, { ...key, text: '二', at: 2 })
    expect(await cachedOcrPatch(scanned, MODEL, deps(full, fp))).toEqual(new Map([[1, '一'], [2, '二']]))
    expect(await cachedOcrPatch(scanned, MODEL, deps(full, fp, 3))).toBeNull()
    expect(await cachedOcrPatch(scanned, 'other-model', deps(full, fp))).toBeNull()
    expect(await cachedOcrPatch(scanned, MODEL, deps(null, fp))).toBeNull()
  })

  it('书身份与书库条目同一规则：元数据缺失时按「书名 - 作者」文件名拆，不写死「未知作者」', async () => {
    const seen: string[] = []
    const named = new File([new Uint8Array(16)], '某扫描书 - 甲作者.pdf', { type: 'application/pdf' })
    const pdf = { numPages: 1, getMetadata: async () => ({ info: {} }), destroy: vi.fn(async () => {}) } as unknown as PDFDocumentProxy
    await cachedOcrPatch(named, MODEL, { openPdf: async () => pdf, local: { get: async () => null, set: async () => {} }, ctxFor: (k) => (seen.push(k), null) })
    expect(seen).toEqual(['某扫描书|甲作者'])
    const plain = new File([new Uint8Array(16)], '无作者扫描书.pdf', { type: 'application/pdf' })
    await cachedOcrPatch(plain, MODEL, { openPdf: async () => pdf, local: { get: async () => null, set: async () => {} }, ctxFor: (k) => (seen.push(k), null) })
    expect(seen[1]).toBe('无作者扫描书|')
  })

  it('打不开 PDF 按 null 处理，不抛错', async () => {
    const broken: OpenOcrDeps = { openPdf: async () => Promise.reject(new Error('bad pdf')), local: { get: async () => null, set: async () => {} }, ctxFor: () => null }
    expect(await cachedOcrPatch(scanned, MODEL, broken)).toBeNull()
  })
})
