// 批量选择里「写到同一个云端摘要文件」的主干名冲突检测（纯函数）
import { cloudCacheService } from '../../../services/cloudCacheService'

/**
 * 云端摘要名 = 去扩展名并清洗后的主干 + `-完整摘要.md`，所以 `甲.txt`、`甲.md`、不同目录的 `甲.md`
 * 都会落到同一个文件。只检测，不改名（改名会让既有缓存失联）。返回冲突的主干名（按首次出现顺序）。
 */
export function findStemConflicts(files: { basename: string }[]): string[] {
  const counts = new Map<string, number>()
  for (const f of files) {
    const stem = cloudCacheService.sanitizeFileName(f.basename)
    counts.set(stem, (counts.get(stem) ?? 0) + 1)
  }
  return [...counts].filter(([, n]) => n > 1).map(([stem]) => stem)
}
