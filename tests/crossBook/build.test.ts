import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import { makeNote, notesFileOf } from '@/notes/notes'
import { artifactPath, buildEnvelope } from '@/services/artifacts/envelope'
import { buildIndex, IndexBuildControl, listNotesTree, type IndexDav } from '@/services/crossBook/build'
import { readIndex } from '@/services/crossBook/store'
import { searchCrossBook } from '@/services/crossBook/match'
import { fileVersion, planIndex } from '@/services/crossBook/plan'
import { gzipText } from '@/services/library/gzip'
import type { WebDAVFileInfo } from '@/services/webdav/types'

const ROOT = '/sync/.juhua/books'
const sampleFile = (filename: string, etag?: string, type: 'file' | 'directory' = 'file'): WebDAVFileInfo =>
  ({ filename, basename: filename.split('/').at(-1)!, type, etag, size: 100, lastmod: 'Mon, 07 Dec 2026 00:00:00 GMT' })
const summary = (i: number, etag = '1') => sampleFile('/sync/书' + i + '-完整摘要.md', etag)
const meta = sampleFile('/sync/书0-完整摘要.meta.json', '1')
const notesPath = artifactPath('/sync', '书0|合成', 'notes')
const md = (title: string, text: string) => '# ' + title + '\n\n**作者**: 合成\n\n## 章节摘要\n\n### 第一章\n\n' + text

function fakeDav(summaries: WebDAVFileInfo[], notes: WebDAVFileInfo[] = []) {
  const downloaded: string[] = []
  const requests: string[] = []
  const files = new Map<string, string | ArrayBuffer>(summaries.map((file) => [
    file.filename,
    md(file.basename.replace('-完整摘要.md', ''), '合成检索结果'),
  ]))
  let active = 0
  let maxActive = 0
  const request = async <T,>(path: string, response: T) => {
    requests.push(path)
    maxActive = Math.max(maxActive, ++active)
    await Promise.resolve()
    active--
    return response
  }
  const view: IndexDav = {
    summaries: async () => request('summaries', { success: true, data: [...summaries] }),
    list: async (path, deep) => request(path + ':' + deep, { success: true, data: [...notes] }),
    download: async (path) => {
      downloaded.push(path)
      return request(path, { success: files.has(path), data: files.get(path) })
    },
  }
  return { view, downloaded, requests, files, maxActive: () => maxActive }
}
const run = (scope: string, dav: IndexDav, control = new IndexBuildControl()) =>
  buildIndex(scope, ROOT, dav, control, () => {})

describe('跨书索引构建', () => {
  it('初次建立、无变化只列目录、单文件变化只下载那份；收录旁路和压缩笔记', async () => {
    const summaries = [summary(0), summary(1), meta]
    const dav = fakeDav(summaries, [sampleFile(notesPath, '1')])
    dav.files.set(meta.filename, JSON.stringify({ version: 1, count: 1, chapters: [
      { index: 0, title: '第一章', meta: { entities: [{ name: '拿破仑', aliases: ['波拿巴'] }] } },
    ] }))
    const now = Date.now()
    const note = makeNote({ id: 'n', chapterId: 'cloud-0', chapterIndex: 0, chapterTitle: '第一章', selected: '特定笔记标记', now })!
    dav.files.set(notesPath, await gzipText(JSON.stringify(buildEnvelope({
      kind: 'notes', title: '书0', bookKey: '书0|合成', now, data: notesFileOf([note]),
    }))))
    await run('incremental', dav.view)
    expect(dav.downloaded).toEqual([summaries[0].filename, meta.filename, summaries[1].filename, notesPath])
    const index = await readIndex('incremental')
    expect(index.books).toHaveLength(2)
    expect(index.builtAt).toBeGreaterThan(0)
    expect(searchCrossBook(index, '波拿巴').groups).toHaveLength(1)
    expect(searchCrossBook(index, '笔记标记').groups[0].hits[0].kind).toBe('note')
    expect((await readIndex('other-account')).books).toEqual([])

    dav.downloaded.length = 0
    dav.requests.length = 0
    await run('incremental', dav.view)
    expect(dav.downloaded).toEqual([])
    expect(dav.requests).toEqual(['summaries', ROOT + ':true'])

    summaries[0] = summary(0, '2')
    dav.files.set(summaries[0].filename, md('书0', '更新过的摘要'))
    await run('incremental', dav.view)
    expect(dav.downloaded).toEqual([summaries[0].filename])
    expect(searchCrossBook(await readIndex('incremental'), '波拿巴').groups).toHaveLength(1)
    expect(searchCrossBook(await readIndex('incremental'), '更新过的摘要').groups).toHaveLength(1)
    expect(dav.maxActive()).toBe(1)

    summaries.splice(2, 1)
    summaries.splice(1, 1)
    dav.downloaded.length = 0
    await run('incremental', dav.view)
    const cleaned = await readIndex('incremental')
    expect(dav.downloaded).toEqual([])
    expect(cleaned.books.map((book) => book.title)).toEqual(['书0'])
    expect(searchCrossBook(cleaned, '波拿巴').groups).toEqual([])
  })

  it('列表失败时不删除任何旧记录，失败计划无写入项', async () => {
    const dav = fakeDav([summary(1)])
    await run('failure', dav.view)
    const before = await readIndex('failure')
    const invalid = { error: '503 WebDAV unavailable' }
    expect(planIndex({ files: [] }, invalid, before)).toEqual(invalid)
    await expect(run('failure', {
      ...dav.view, summaries: async () => ({ success: true, data: [] }),
      list: async () => ({ success: false, error: invalid.error, status: 503 }),
    })).rejects.toThrow(invalid.error)
    await expect(run('failure', { ...dav.view, summaries: async () => ({ success: false, error: 'sync failed' }) })).rejects.toThrow('sync failed')
    expect(await readIndex('failure')).toEqual(before)
  })

  it('深度 403 时逐书目录读取，明确 404 视为尚未存笔记，子目录失败中止', async () => {
    const folder = notesPath.slice(0, -'/notes.json.gz'.length)
    const list = vi.fn<IndexDav['list']>(async (path, deep) => {
      if (deep) return { success: false, status: 403 }
      if (path === ROOT) return { success: true, data: [sampleFile(folder, undefined, 'directory')] }
      return { success: true, data: [sampleFile(notesPath)] }
    })
    expect(await listNotesTree(ROOT, list)).toEqual({ files: [sampleFile(notesPath)] })
    expect(list.mock.calls).toEqual([[ROOT, true], [ROOT, false], [folder, false]])
    expect(await listNotesTree(ROOT, async () => ({ success: false, status: 404 }))).toEqual({ files: [] })
    expect(await listNotesTree(ROOT, async (_path, deep) => ({ success: false, status: deep ? 403 : 404 }))).toEqual({ files: [] })
    expect(await listNotesTree(ROOT, (path, deep) => path === folder
      ? Promise.resolve({ success: false, status: 500, error: 'unavailable folder' }) : list(path, deep))).toEqual({ error: 'unavailable folder' })
  })

  it('取消时保留已持久化 40 本，续传只下载余下书', async () => {
    const books = Array.from({ length: 43 }, (_, i) => summary(i))
    const dav = fakeDav(books)
    const control = new IndexBuildControl()
    await expect(buildIndex('cancel', ROOT, dav.view, control, ({ done }) => {
      if (done === 40) control.cancel()
    })).rejects.toMatchObject({ name: 'AbortError' })
    expect((await readIndex('cancel')).books).toHaveLength(40)
    dav.downloaded.length = 0
    await run('cancel', dav.view)
    expect(dav.downloaded).toEqual(books.slice(40).map((book) => book.filename))
    expect((await readIndex('cancel')).books).toHaveLength(43)
  })

  it('暂停一个文件后允许交互请求先入队，继续后才下载下一文件', async () => {
    const books = [summary(1), summary(2)]
    const dav = fakeDav(books)
    const control = new IndexBuildControl()
    let paused!: () => void
    const waiting = new Promise<void>((resolve) => { paused = resolve })
    const task = buildIndex('pause', ROOT, dav.view, control, ({ done }) => {
      if (done === 1) {
        control.pause()
        paused()
      }
    })
    await waiting
    expect(dav.downloaded).toEqual([books[0].filename])
    await dav.view.summaries()
    control.resume()
    await task
    expect(dav.requests.slice(-3)).toEqual([books[0].filename, 'summaries', books[1].filename])
  })

  it('版本 ETag 优先，缺失时使用修改时间和大小', () => {
    const file = summary(0)
    expect(fileVersion({ ...file, size: 123 })).toBe(fileVersion(file))
    const withoutEtag = { ...file, etag: undefined }
    expect(fileVersion({ ...withoutEtag, size: 123 })).not.toBe(fileVersion(withoutEtag))
  })
})
