import type { BatchProcessingConfig, BatchQueueItem } from '@/stores/batchQueueState'
import type { ProcessingOptions, WebDAVConfig } from '@/stores/types'
import { triggerBlobDownload } from '@/utils/download'
import { fixedIO, mdPath, type WritebackIO } from '../cloudWrite/io'
import { fetchPending } from '../cloudWrite/pending'
import { parseMetadataFromContent, stripMetadataFromContent } from '../metadataHeader'
import { batchSourceTarget } from '../runConfig/batch'
import { webdavTargetKey, webdavTargetToken } from '../webdavProxyUtils'
import { webdavService } from '../webdavService'
import { isStrongTag } from '../webdav/capabilities'
import { sourceDigest } from '../source/identity'
import { baseName } from './libraryIndex'
import { eligible, type DashboardRow } from './dashboard'

/** 书库处理的是章节摘要。已有完整结果由队列按原书身份复核后跳过。 */
export async function queueSelection(rows: DashboardRow[], dav: WebDAVConfig, p: ProcessingOptions, retry: boolean) {
  const sourceTarget = batchSourceTarget(dav)
  const items = []
  for (const { entry, stage } of rows) {
    const guarded = retry || stage === 'check' || stage === 'partial'
    let librarySource: NonNullable<BatchQueueItem['librarySource']>
    if (isStrongTag(entry.etag)) librarySource = { etag: entry.etag, retry: guarded }
    else {
      const target = await webdavTargetToken(webdavTargetKey(dav))
      const r = await webdavService.getFileContents(entry.path, 'binary', { target, versioned: true })
      if (!r.success || !r.data || typeof r.data === 'string' || r.data.byteLength !== entry.size) {
        throw new Error('无法确认原书版本，请刷新书库后重新选择。')
      }
      librarySource = { digest: await sourceDigest(r.data), retry: guarded }
    }
    items.push({ fileName: baseName(entry.path), filePath: entry.path, fileSize: entry.size,
      sourceTarget, sourceVersion: librarySource.etag, librarySource })
  }
  const config: BatchProcessingConfig = {
    sourcePath: dav.browsePath || dav.syncPath || '/fastReader', maxFiles: 0, skipProcessed: true, order: 'sequential',
    processingMode: 'summary', bookType: p.bookType, chapterDetectionMode: p.chapterDetectionMode,
    outputLanguage: p.outputLanguage, chapterConcurrency: p.chapterConcurrency, bookContextSnapshot: p.bookContextSnapshot === true,
    extractionOptions: {
      useSmartDetection: p.useSmartDetection, skipNonEssentialChapters: p.skipNonEssentialChapters,
      maxSubChapterDepth: p.maxSubChapterDepth, chapterNamingMode: p.chapterNamingMode,
      epubTocDepth: p.epubTocDepth, epubTocRestructure: p.epubTocRestructure,
    },
  }
  return { items, config }
}

async function readResult(row: DashboardRow, io: WritebackIO) {
  const name = baseName(row.entry.path)
  let md: string | undefined
  if (row.localId) {
    const job = await fetchPending(row.localId)
    if (job?.target === io.target && job?.name === name) md = job.packet?.md
  } else {
    const path = mdPath(name, io)
    if (baseName(path) !== row.entry.summaryFile) return
    const result = await io.read(path)
    if (result.status === 'ok') md = result.text
  }
  if (!md || !stripMetadataFromContent(md).trim()) return
  const original = parseMetadataFromContent(md)?.fileName
  if (original ? original !== name : row.conflict && !row.localId) return
  return md
}

/** 只在用户确认导出后读取选中的结果，任何失败均不回退到重新生成。 */
export async function exportSummaries(rows: DashboardRow[], io = fixedIO()) {
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  let saved = 0
  for (const row of rows) {
    if (!eligible(row, 'export')) continue
    const md = await readResult(row, io).catch(() => undefined)
    if (!md) continue
    const name = baseName(row.entry.path).replace(/[<>:"/\\|?*]/g, '_')
    zip.file(++saved + '-' + name + '.md', md)
  }
  if (saved) triggerBlobDownload(await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }), '书库摘要.zip')
  return saved
}
