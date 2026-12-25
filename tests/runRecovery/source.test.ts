import { describe, it, expect, vi } from 'vitest'
import { fixture, md, extraction } from './fixture'
import { buildFixtureEpub } from '../services/epubTocFixtureBuilder'
import { useConfigStore } from '@/stores/configStore'
import { webdavService } from '@/services/webdavService'
import { webdavTargetKey } from '@/services/webdavProxyUtils'
import { AIService } from '@/services/ai'
import { EpubProcessor } from '@/services/epubProcessor'
import { fileToArrayBuffer } from '@/utils/file'
import { splitPlainText } from '@/services/pipeline/plainText'
import { createLocalPipelineCache } from '@/services/pipeline/persistence'
import { bookIdentity, bookPrefix } from '@/services/pipeline/cacheKeys'
import { cacheService } from '@/services/cacheService'
import { estimatePipelineRun } from '@/services/runEstimate'
import { captureRunConfig } from '@/services/runConfig'
import {
  hashChapters, prepareRecovery, restoreSelection, sourceFileIdentity,
  markRunCompleted, previewRecovery, readRun, recoveryConfigDigest, saveNewRun, type PreparedRecovery, type RunRecord,
} from '@/services/runRecovery'

describe('恢复前的来源和选章核对', () => {
  it('真实缓存和预估：24 章里 9 章可复用，清除缓存后原 9 章重新计入', async () => {
    const text = Array.from({ length: 24 }, (_, i) => '# 标题' + i + '\n' + '测试段落'.repeat(100) + i).join('\n')
    const file = new File([text], '书.md')
    const chapters = splitPlainText(text, '书')
    expect(chapters).toHaveLength(24)
    const config = await recoveryConfigDigest(captureRunConfig(useConfigStore.getState()))
    const run = await fixture({ file, chapters, selectedIds: new Set(chapters.map(ch => ch.id)), config })
    const context = {
      bookId: await bookIdentity(file), modelId: 'test:model', outputLanguage: 'zh', bookType: 'non-fiction',
      promptConfig: null, readingPurpose: run.purpose, customPrompt: run.extra,
    } as const
    const cache = (await createLocalPipelineCache(context))!
    await saveNewRun(run)
    for (let i = 0; i < 9; i++) {
      await cache.setChapter('summary', chapters[i], '已完成的章节总结')
      await markRunCompleted(run.id, i)
    }
    const current = (await readRun())!
    const inspect = async (saved: RunRecord, book: PreparedRecovery) => ({
      config, estimate: await estimatePipelineRun({ ...context, mode: saved.mode, bookTitle: saved.title,
        chapters: book.chapters.filter(ch => book.selectedIds.has(ch.id)), pricing: null }),
    })
    const before = await previewRecovery(current, file, inspect)
    expect(before).toMatchObject({ ready: true, reusable: 9, remaining: 15, redo: 0, changes: [] })
    await cacheService.deleteByPrefix(bookPrefix(context.bookId))
    const after = await previewRecovery(current, file, inspect)
    expect(after).toMatchObject({ ready: true, reusable: 0, remaining: 24, redo: 9 })
    if (before.ready && after.ready) {
      expect(before.inspection.estimate.breakdown.chapterCalls).toBe(15)
      expect(after.inspection.estimate.breakdown.chapterCalls).toBe(24)
      expect(after.inspection.estimate.inputTokens).toBeGreaterThan(before.inspection.estimate.inputTokens)
    }
  })

  it('本地须重选，未选中的末章在 64KB 后仅变一个字也不能继续', async () => {
    const prefix = '# 甲\n' + 'x'.repeat(70000) + '\n# 乙\n'
    const file = new File([prefix + '1'], '原.md')
    const run = await fixture({ file, chapters: splitPlainText(prefix + '1', '原'), selectedIds: new Set(['1']) })
    expect(run.identity).toMatch(/^sha256-[a-f0-9]{64}$/)
    await expect(prepareRecovery(run)).rejects.toThrow('重新选择')
    await expect(prepareRecovery(run, new File([prefix + '2'], file.name))).rejects.toThrow('内容与原任务不一致')
    const result = await prepareRecovery(run, new File([prefix + '1'], '改名.md'))
    expect(result.file.name).toBe(file.name)
    expect(result.selectedIds).toEqual(new Set(['1']))
    await expect(prepareRecovery({ ...run, extractionVersion: 2 }, file)).rejects.toThrow('提取版本')
  })

  it('重复章只保留选中位置，唯一章可重排；丢失与歧义都列明', async () => {
    const run = await fixture()
    const book = await prepareRecovery(run, new File([md], '书.md'))
    expect(book.selectedIds).toEqual(new Set(['2', '3']))
    expect(book.originalIndex.get('2')).toBe(1)
    const moved = splitPlainText('# 末章\n尾部\n# 相同\n已改变\n# 相同\n原文片段', '书')
    const restored = restoreSelection(run.selected, moved, await hashChapters(moved))
    expect(restored.originalIndex).toEqual(new Map([['1', 2]]))
    expect(restored.unmatched).toEqual([run.selected[0]])
    const ambiguous = splitPlainText('# 末章\n尾部\n# 末章\n尾部', '书')
    expect(restoreSelection(run.selected, ambiguous, await hashChapters(ambiguous)).unmatched).toEqual(run.selected)
  })

  it('WebDAV 先核目标、按原路径带目标摘要下载、复核内容和服务端目标变动', async () => {
    const state = useConfigStore.getState()
    const cfg = { ...state.webdavConfig, enabled: true, serverUrl: 'https://example.org/', username: 'reader' }
    const getState = vi.spyOn(useConfigStore, 'getState').mockReturnValue({ ...state, webdavConfig: cfg })
    const fetchBook = vi.spyOn(webdavService, 'getFileContents')
    vi.spyOn(webdavService, 'isInitialized').mockReturnValue(true)
    const run = await fixture({ dav: { target: webdavTargetKey(cfg), path: '/书/书.md' } })
    getState.mockReturnValueOnce({ ...state, webdavConfig: { ...cfg, username: 'changed' } })
    await expect(prepareRecovery(run)).rejects.toThrow('目标已更改')
    expect(fetchBook).not.toHaveBeenCalled()
    fetchBook.mockResolvedValueOnce({ success: false, status: 409 })
    await expect(prepareRecovery(run)).rejects.toThrow('目标已更改')
    fetchBook.mockResolvedValueOnce({ success: true, data: new TextEncoder().encode(md + '变').buffer })
    await expect(prepareRecovery(run)).rejects.toThrow('内容与原任务不一致')
    fetchBook.mockResolvedValueOnce({ success: true, data: new TextEncoder().encode(md).buffer })
    const result = await prepareRecovery(run)
    expect(result.unmatched).toEqual([])
    expect(fetchBook).toHaveBeenLastCalledWith('/书/书.md', 'binary', { target: expect.stringMatching(/^[a-f0-9]{64}$/) })
    expect(await sourceFileIdentity(result.file)).toEqual(run.identity)
  })

  it('真实 EPUB 无编号长目录，模型可用但目录缓存缺失时只用算法，沿用提取版本', async () => {
    const labels = Array.from({ length: 32 }, (_, i) => '故事' + i)
    const file = await buildFixtureEpub({
      name: '目录测试',
      spine: [{ file: 'text.html', body: labels.map((label, i) => '<span id="a' + i + '"></span><p>' + label.repeat(50) + '</p>').join('') }],
      toc: labels.map((label, i) => ({ label, href: 'text.html#a' + i })),
    })
    const state = useConfigStore.getState()
    vi.spyOn(useConfigStore, 'getState').mockReturnValue({
      ...state, aiConfig: { ...state.aiConfig, hasCredentials: true, model: 'fixture-test' },
    })
    const ask = vi.spyOn(AIService.prototype, 'refineTocLevels').mockResolvedValue(null)
    const processor = new EpubProcessor()
    processor.configureExtractionVersion(2)
    const { chapters } = await processor.extractBookData(file, false, true, 0, 'auto', 'epub-toc', 1)
    processor.destroy()
    const run = await fixture({ file, chapters, extraction, extractionVersion: 2, selectedIds: new Set([chapters[0].id]) })
    const version = vi.spyOn(EpubProcessor.prototype, 'configureExtractionVersion')
    class TestFile extends File {
      arrayBuffer() { return fileToArrayBuffer(this) }
    }
    vi.stubGlobal('File', TestFile)
    const result = await prepareRecovery(run, file)
    expect(result.cacheOnlyToc).toBe(true)
    expect(result.unmatched).toEqual([])
    expect(version).toHaveBeenCalledWith(2)
    expect(ask).not.toHaveBeenCalled()
    result.dispose()
  })
})
