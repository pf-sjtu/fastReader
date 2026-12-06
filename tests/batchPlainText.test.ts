/**
 * 批量处理放开纯文本（update-batch-plain-text）：
 * 白名单与书库同一常量、批量提取与单书同一套切章、书名去扩展名、同名冲突提示、本机缓存命中。
 */
import 'fake-indexeddb/auto'
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { WebDAVFileInfo } from '../src/services/webdavService'
import { BOOK_EXTENSIONS } from '../src/services/library/libraryService'
import { BATCH_EXTENSIONS, isBatchBook } from '../src/components/project/batch/useBatchFileSelection'
import { findStemConflicts } from '../src/components/project/batch/stemConflicts'
import { createBatchCache, extractChaptersFromData } from '../src/services/pipeline/batchItem'
import { plainBookTitle, splitPlainText } from '../src/services/pipeline/plainText'
import type { ExtractionOptions } from '../src/services/pipeline/extract'

const file = (basename: string, type: 'file' | 'directory' = 'file'): WebDAVFileInfo =>
  ({ basename, filename: `/books/${basename}`, type, size: 1 }) as WebDAVFileInfo

const bytesOf = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer

describe('批量白名单', () => {
  it('与书库共用同一常量', () => {
    expect(BATCH_EXTENSIONS).toBe(BOOK_EXTENSIONS)
  })

  it('五种扩展名可选、大小写不敏感、.docx 与目录不可选', () => {
    for (const n of ['甲.epub', '乙.pdf', '丙.txt', '丁.MD', '戊.markdown', '己.TXT']) {
      expect(isBatchBook(file(n)), n).toBe(true)
    }
    expect(isBatchBook(file('己.docx'))).toBe(false)
    expect(isBatchBook(file('目录.txt', 'directory'))).toBe(false)
  })
})

describe('批量提取纯文本与单书同一套切章', () => {
  const cases = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/plain-text-cases.json'), 'utf8')) as {
    name: string
    content: string
    fallbackTitle: string
  }[]
  const opts = {} as ExtractionOptions

  // 空 / 纯空白正文：splitPlainText 给一章空正文，批量有意返回 0 章（见下方单独用例）
  for (const c of cases.filter((x) => x.content.trim())) {
    it(c.name, async () => {
      // 夹具里的 fallbackTitle 即书名主干；批量用 `${主干}.md` 提取应与 splitPlainText 逐章一致
      const chapters = await extractChaptersFromData(`${c.fallbackTitle}.md`, bytesOf(c.content), opts)
      const expected = splitPlainText(c.content, plainBookTitle(`${c.fallbackTitle}.md`))
      expect(chapters.map((x) => [x.id, x.title, x.content])).toEqual(expected.map((x) => [x.id, x.title, x.content]))
    })
  }

  it('Markdown 三个二级标题得到三章', async () => {
    const md = '## 一\n甲甲\n\n## 二\n乙乙\n\n## 三\n丙丙\n'
    const chapters = await extractChaptersFromData('笔记.md', bytesOf(md), opts)
    expect(chapters.map((c) => c.title)).toEqual(['一', '二', '三'])
  })

  it('正文为空解码后得到 0 章（引擎据此报「未能提取到任何章节」）', async () => {
    expect(await extractChaptersFromData('空.txt', bytesOf(''), opts)).toHaveLength(0)
  })
})

describe('书名', () => {
  it.each([
    ['读书笔记.md', '读书笔记'],
    ['v1.2 说明.markdown', 'v1.2 说明'],
    ['甲.TXT', '甲'],
  ])('%s → %s', (name, title) => {
    expect(plainBookTitle(name)).toBe(title)
  })
})

describe('findStemConflicts', () => {
  it('同目录同主干不同扩展', () => {
    expect(findStemConflicts([file('甲.txt'), file('甲.md'), file('乙.pdf')])).toEqual(['甲'])
  })

  it('跨目录同名文件', () => {
    const a = { ...file('甲.md'), filename: '/a/甲.md' }
    const b = { ...file('甲.md'), filename: '/b/甲.md' }
    expect(findStemConflicts([a, b])).toEqual(['甲'])
  })

  it('无冲突', () => {
    expect(findStemConflicts([file('甲.txt'), file('乙.md')])).toEqual([])
    expect(findStemConflicts([])).toEqual([])
  })

  it('与云端摘要名同一清洗规则（特殊字符与空白折叠）', () => {
    expect(findStemConflicts([file('甲 乙.txt'), file('甲  乙.md')])).toEqual(['甲 乙'])
  })
})

describe('章节缓存命中', () => {
  it('同一纯文本书第二次批量处理时章节全部命中', async () => {
    const md = '## 一\n' + '甲'.repeat(80) + '\n\n## 二\n' + '乙'.repeat(80) + '\n'
    const ctx = { modelId: 'p:m', outputLanguage: 'zh' as const, bookType: 'non-fiction' as const, promptConfig: null }
    const first = await extractChaptersFromData('缓存书.md', bytesOf(md), {} as ExtractionOptions)
    const cache1 = await createBatchCache(bytesOf(md), ctx)
    expect(cache1).not.toBeNull()
    for (const c of first) await cache1!.setChapter('summary', c, `摘要-${c.id}`)

    // 第二次：重新下载 / 重新提取（含不同扩展名，书名不进缓存键）
    const second = await extractChaptersFromData('缓存书.markdown', bytesOf(md), {} as ExtractionOptions)
    const cache2 = await createBatchCache(bytesOf(md), ctx)
    for (const c of second) expect(await cache2!.getChapter('summary', c)).toBe(`摘要-${c.id}`)
  })
})
