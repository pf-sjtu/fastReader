import type { ChapterData } from '@/types/chapter'
import { detectBookFormat, getMimeType } from '@/utils/file'
import { useConfigStore } from '@/stores/configStore'
import { webdavTargetKey, webdavTargetToken } from '../webdavProxyUtils'
import { downloadBookData } from '../pipeline/batchItem'
import { webdavService } from '../webdavService'
import { extractRecoveryBook } from './extract'
import { checkExtraction, fileBytes, hashChapters, sourceFileIdentity, type RunRecord, type SavedChapter } from './record'

/** 唯一匹配允许目录偏移。重复条目只能按原位置还原，绝不扩选。 */
export function restoreSelection(saved: readonly SavedChapter[], chapters: readonly ChapterData[], hashes: readonly string[]) {
  const byHash = new Map<string, number[]>()
  hashes.forEach((hash, i) => {
    const indices = byHash.get(hash) ?? []
    indices.push(i)
    byHash.set(hash, indices)
  })
  const originalIndex = new Map<string, number>()
  const unmatched: SavedChapter[] = []
  for (const item of saved) {
    const matches = byHash.get(item.hash) ?? []
    const index = !item.duplicate && matches.length === 1 ? matches[0] : item.index
    const ch = chapters[index]
    if (!ch || ch.title !== item.title || hashes[index] !== item.hash || originalIndex.has(ch.id)) {
      unmatched.push(item)
    } else {
      originalIndex.set(ch.id, item.index)
    }
  }
  return { selectedIds: new Set(originalIndex.keys()), originalIndex, unmatched }
}

const targetChanged = () => new Error('WebDAV 同步目标已更改，请切回原目标再继续。')

export async function checkRunTarget(source: RunRecord['source']) {
  if (source.kind !== 'webdav') return
  const cfg = useConfigStore.getState().webdavConfig
  const key = webdavTargetKey(cfg)
  if (!cfg.enabled || await webdavTargetToken(key) !== source.targetToken) throw targetChanged()
  return key
}

async function getBytes(record: RunRecord, localFile?: File) {
  if (record.source.kind === 'local') {
    if (!localFile) throw new Error('请重新选择本地文件。')
    return fileBytes(localFile)
  }
  const target = await checkRunTarget(record.source)
  if (!webdavService.isInitialized()) {
    const init = await webdavService.initialize(useConfigStore.getState().webdavConfig, { readOnly: true })
    if (!init.success) throw new Error('无法连接 WebDAV，请检查连接后再试。')
    await checkRunTarget(record.source)
  }
  const result = await downloadBookData(record.source.path, target)
  if (result.changed) throw targetChanged()
  await checkRunTarget(record.source)
  if (!result.success || !result.data) throw new Error('未能从 WebDAV 取回原文件，请检查连接和路径。')
  return result.data
}

/** 用记录里的文件名切章，避免重选时改名导致纯文本标题与后续缓存目标变化。 */
export async function prepareRecovery(record: RunRecord, localFile?: File) {
  const bytes = await getBytes(record, localFile)
  if (await sourceFileIdentity(bytes) !== record.identity) {
    throw new Error('文件内容与原任务不一致，无法继续。请使用原文件。')
  }
  const file = new File([bytes], record.fileName, {
    type: getMimeType(record.fileName), lastModified: localFile?.lastModified ?? 0,
  })
  checkExtraction(file, record.extractionVersion)
  const result = await extractRecoveryBook(file, bytes, record)
  try {
    const selection = restoreSelection(record.selected, result.chapters, await hashChapters(result.chapters))
    return {
      file, ...result, ...selection,
      cacheOnlyToc: detectBookFormat(file) === 'epub' && record.extraction.chapterDetectionMode === 'epub-toc'
        && record.extraction.epubTocRestructure !== false,
    }
  } catch (error) {
    result.dispose()
    throw error
  }
}

export type PreparedRecovery = Awaited<ReturnType<typeof prepareRecovery>>
