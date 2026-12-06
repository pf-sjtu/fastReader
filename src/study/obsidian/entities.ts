/**
 * 实体合并：各章旁路实体 ∪ 图表实体节点，按规范名（去首尾空白、折叠空白、大小写不敏感）合并。
 * 产出「实体 → 出现过的章节下标」，章节页的「出场实体」与实体页的「出现章节」都由它派生。
 */
import type { VaultChapterEntity, VaultChartNode } from './types'

export interface MergedEntity {
  /** 规范名键（小写、折叠空白） */
  key: string
  /** 显示名：第一次出现时的写法 */
  name: string
  type?: string
  aliases: string[]
  /** 图表节点的描述 */
  description?: string
  /** 出现的章节下标（指向调用方传入的 `chapters` 数组），升序、去重 */
  chapters: number[]
}

export const entityKeyOf = (name: string): string => name.replace(/\s+/g, ' ').trim().toLowerCase()

/**
 * @param chapterEntities 每个**导出章节**的旁路实体（数组下标 = 章节下标）
 * @param nodes 图表实体节点
 * @returns 实体按「首次出现的章节顺序，其后是只在图表里的实体（按节点顺序）」排列
 */
export function mergeEntities(
  chapterEntities: readonly (readonly VaultChapterEntity[] | undefined)[],
  nodes: readonly VaultChartNode[] = []
): MergedEntity[] {
  const byKey = new Map<string, MergedEntity>()
  const touch = (name: string, type: string | undefined, aliases: readonly string[] | undefined): MergedEntity | null => {
    const display = name.replace(/\s+/g, ' ').trim()
    const key = entityKeyOf(display)
    if (!key) return null
    let e = byKey.get(key)
    if (!e) {
      e = { key, name: display, aliases: [], chapters: [] }
      byKey.set(key, e)
    }
    if (!e.type && type?.trim()) e.type = type.trim()
    for (const alias of aliases ?? []) {
      const a = alias.replace(/\s+/g, ' ').trim()
      if (a && entityKeyOf(a) !== key && !e.aliases.some((x) => entityKeyOf(x) === entityKeyOf(a))) e.aliases.push(a)
    }
    return e
  }

  chapterEntities.forEach((list, index) => {
    for (const item of list ?? []) {
      const e = touch(item.name, item.type, item.aliases)
      if (e && !e.chapters.includes(index)) e.chapters.push(index)
    }
  })
  for (const node of nodes) {
    const e = touch(node.name, node.type, undefined)
    const desc = node.description?.trim()
    if (e && desc && !e.description) e.description = desc
  }
  return [...byKey.values()]
}
