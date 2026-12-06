/**
 * 章节标题 / 序号匹配：旁路还原、笔记归位、总结章 ↔ 原文章映射共用，不再各写一遍。
 * 纯函数，无 React / store 依赖。
 */

/** 标题规范化：小写并去掉空白、标点与符号 */
export const looseTitle = (s: string): string => s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')

/** 两个标题互相包含（规范化后），任一为空视为不兼容 */
export function titlesCompatible(a: string, b: string): boolean {
  const x = looseTitle(a)
  const y = looseTitle(b)
  return !!x && !!y && (x.includes(y) || y.includes(x))
}

/** 规范化后与 `title` 相等的第一个候选下标；标题规范化后为空则找不到 */
export function findIndexByTitle(title: string, list: ReadonlyArray<{ title: string }>): number {
  const key = looseTitle(title)
  if (!key) return -1
  return list.findIndex((c) => looseTitle(c.title) === key)
}

/** 规范化后与 `title` 相等且**只有一个**候选时返回其下标；重复（如多卷本的「第一章」）返回 -1 */
export function findUniqueIndexByTitle(title: string, list: ReadonlyArray<{ title: string }>): number {
  const key = looseTitle(title)
  if (!key) return -1
  let hit = -1
  for (let i = 0; i < list.length; i++) {
    if (looseTitle(list[i].title) !== key) continue
    if (hit >= 0) return -1
    hit = i
  }
  return hit
}

/** 序号处的候选标题与 `title` 兼容才返回该序号，否则 -1 */
export function findIndexAt(title: string, index: number, list: ReadonlyArray<{ title: string }>): number {
  const at = list[index]
  return at && titlesCompatible(title, at.title) ? index : -1
}
