import { accepts, partsOf } from '../cloudWrite/parts'
import type { WebDAVFileInfo, WebDAVOperationResult } from '@/services/webdav/types'
import { gunzipToText, isGzip } from '@/services/library/gzip'
import { parseMetaSidecar } from '@/services/pipeline/metaSidecar'
import { fileVersion, planIndex, type Listed } from './plan'
import { fingerprintBook, recordFromMarkdown, recordFromNotes, withSidecar, type IndexedBook, type IndexedNotes } from './record'
import { changeBook, changeNotes, markIndexBuilt, readIndex } from './store'

export interface IndexDav {
  summaries(): Promise<WebDAVOperationResult<WebDAVFileInfo[]>>
  list(path: string, deep: boolean): Promise<WebDAVOperationResult<WebDAVFileInfo[]>>
  download(path: string, format: 'text' | 'binary', signal: AbortSignal): Promise<WebDAVOperationResult<string | ArrayBuffer>>
}

export interface BuildProgress {
  done: number
  total: number | null
}

export class IndexBuildControl {
  private controller = new AbortController()
  private paused = false
  private wake: (() => void) | undefined
  private isCurrent: () => boolean

  constructor(isCurrent: () => boolean = () => true) {
    this.isCurrent = isCurrent
  }

  get signal() { return this.controller.signal }
  pause() { this.paused = true }
  resume() {
    this.paused = false
    this.wake?.()
    this.wake = undefined
  }
  cancel() {
    this.controller.abort()
    this.resume()
  }

  check() {
    if (!this.isCurrent()) this.cancel()
    this.signal.throwIfAborted()
  }

  async beforeRequest() {
    this.check()
    if (this.paused) await new Promise<void>((resolve) => { this.wake = resolve })
    this.check()
  }
}

const listed = (r: WebDAVOperationResult<WebDAVFileInfo[]>): Listed =>
  r.success && r.data ? { files: r.data } : { error: r.error ?? '无法读取 WebDAV 目录' }

export async function listNotesTree(root: string, list: IndexDav['list']): Promise<Listed> {
  const deep = await list(root, true)
  if (deep.status === 404) return { files: [] }
  const pick = (files: WebDAVFileInfo[]) => files.filter((f) => {
    const relative = f.filename.startsWith(root + '/') ? f.filename.slice(root.length + 1) : ''
    return f.type === 'file' && /^[^/]+\/notes\.json\.gz$/.test(relative)
  })
  if (deep.status !== 403) {
    const result = listed(deep)
    return 'error' in result ? result : { files: pick(result.files) }
  }
  const shallow = await list(root, false)
  if (shallow.status === 404) return { files: [] }
  const rootList = listed(shallow)
  if ('error' in rootList) return rootList
  const files: WebDAVFileInfo[] = []
  // 产物路径固定为根 / 书身份目录 / notes.json.gz，一层目录足够。
  const dirs = new Set(rootList.files.filter((f) =>
    f.type === 'directory' && f.filename === root + '/' + f.basename).map((f) => f.filename))
  for (const dir of dirs) {
    const child = listed(await list(dir, false))
    if ('error' in child) return child
    files.push(...pick(child.files))
  }
  return { files }
}

const unchangedBook = (a: IndexedBook | null | undefined, b: IndexedBook | null | undefined) =>
  a?.contentHash === b?.contentHash && a?.mdVersion === b?.mdVersion && a?.metaVersion === b?.metaVersion
const unchangedNotes = (a: IndexedNotes | null | undefined, b: IndexedNotes | null | undefined) =>
  a?.version === b?.version && JSON.stringify(a?.notes) === JSON.stringify(b?.notes)

export async function buildIndex(
  scope: string, notesRoot: string, dav: IndexDav, control: IndexBuildControl,
  onProgress: (progress: BuildProgress) => void,
) {
  const request = async <T,>(run: () => Promise<T>): Promise<T> => {
    await control.beforeRequest()
    const result = await run()
    control.check()
    return result
  }
  const download = async (file: WebDAVFileInfo, format: 'text' | 'binary') => {
    const result = await request(() => dav.download(file.filename, format, control.signal))
    if (!result.success || result.data === undefined) throw new Error(result.error ?? file.basename)
    return result.data
  }
  onProgress({ done: 0, total: null })
  const summaries = listed(await request(dav.summaries))
  if ('error' in summaries) throw new Error(summaries.error)
  const notes = await listNotesTree(notesRoot, (path, deep) => request(() => dav.list(path, deep)))
  const plan = planIndex(summaries, notes, await readIndex(scope))
  if ('error' in plan) throw new Error(plan.error)
  const total = plan.books.length + plan.notes.length + plan.deletedBooks.length + plan.deletedNotes.length
  let done = 0
  const completed = () => onProgress({ done: ++done, total })
  const errors: unknown[] = []
  onProgress({ done, total })

  for (const { md, meta, before, mdChanged, metaChanged } of plan.books) {
    await control.beforeRequest()
    try {
      const content = mdChanged || (meta && metaChanged) ? String(await download(md, 'text')) : ''
      const parts = partsOf(content)
      const metaBinding = parts ? parts.meta ?? '' : null
      const row = mdChanged ? recordFromMarkdown(md.basename, content) : before
      if (!row) throw new Error(md.basename + ': 无法读取摘要')
      let sidecar = before?.sidecar ?? null
      if (meta && (metaChanged || before?.metaBinding !== metaBinding)) {
        const raw = String(await download(meta, 'text'))
        const valid = await accepts(content, 'meta', raw)
        sidecar = valid ? parseMetaSidecar(raw) : null
        if (valid && !sidecar) throw new Error(meta.basename + ': 无法读取章节旁路')
      } else if (!meta) sidecar = null
      const book = fingerprintBook({
        ...withSidecar(row, sidecar),
        metaBinding,
        mdVersion: fileVersion(md),
        metaVersion: meta && fileVersion(meta),
      })
      control.check()
      await changeBook(scope, book.id, (current) => unchangedBook(current, before) ? book : undefined)
    } catch (error) {
      control.check()
      errors.push(error)
    }
    completed()
  }
  for (const { file, before } of plan.notes) {
    await control.beforeRequest()
    try {
      const data = await download(file, 'binary')
      if (typeof data === 'string') throw new Error(file.basename)
      const raw = isGzip(data) ? await gunzipToText(data) : new TextDecoder().decode(data)
      const row = recordFromNotes(file.filename, raw, Date.now())
      control.check()
      await changeNotes(scope, row.id, (current) =>
        unchangedNotes(current, before) ? { ...row, version: fileVersion(file) } : undefined)
    } catch (error) {
      control.check()
      errors.push(error)
    }
    completed()
  }
  for (const book of plan.deletedBooks) {
    await control.beforeRequest()
    await changeBook(scope, book.id, (current) => unchangedBook(current, book) ? null : undefined)
    completed()
  }
  for (const entry of plan.deletedNotes) {
    await control.beforeRequest()
    await changeNotes(scope, entry.id, (current) => unchangedNotes(current, entry) ? null : undefined)
    completed()
  }
  control.check()
  if (errors.length) throw new Error(String(errors[0]))
  await markIndexBuilt(scope)
}
