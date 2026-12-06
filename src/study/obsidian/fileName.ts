/**
 * Obsidian 文件名净化与去重（纯函数）。
 *
 * 规则（openspec export-integrations「文件名净化与去重」）：
 * `\ / : * ? " < > | # ^ [ ]` 与控制字符 → `-`；折叠连续空白与连续 `-`；去掉首尾空白、`.`（以及首尾 `-`，
 * 否则「全是非法字符」会净化成一个孤零零的 `-` 而不是 `untitled`）；按码点截到 80；清洗后为空用 `untitled`。
 */

export const MAX_NAME_CODEPOINTS = 80
export const FALLBACK_NAME = 'untitled'

// eslint-disable-next-line no-control-regex
const ILLEGAL = /[\\/:*?"<>|#^[\]\u0000-\u001f\u007f]/g
const EDGE = /^[\s.-]+|[\s.-]+$/g

/** 按码点截断：直接 slice 会把代理对（emoji）劈成半个字符 */
const truncate = (text: string, max: number): string => Array.from(text).slice(0, max).join('')

export function sanitizeVaultName(raw: string, max = MAX_NAME_CODEPOINTS): string {
  const clean = (s: string) => s.replace(ILLEGAL, '-').replace(/\s+/g, ' ').replace(/-{2,}/g, '-').replace(EDGE, '')
  // 截断后再清一次：截断点可能正好落在空白 / `.` / `-` 之后
  const out = clean(truncate(clean(raw), max))
  return out || FALLBACK_NAME
}

/** wikilink 显示文字：`|` `[` `]` 会破坏 `[[目标|显示]]` 语法，换成 `-`；换行折成空格 */
export function sanitizeLinkText(raw: string): string {
  return raw.replace(/[|[\]]/g, '-').replace(/\s+/g, ' ').trim()
}

/** `[[目标]]`；显示文字与目标不同（净化后仍不同）时写成 `[[目标|显示]]` */
export function wikilink(target: string, display?: string): string {
  const shown = display === undefined ? target : sanitizeLinkText(display)
  return !shown || shown === target ? `[[${target}]]` : `[[${target}|${shown}]]`
}

/**
 * 全库基名分配器：大小写不敏感去重，重名依次追加 ` (2)`、` (3)`。
 * Obsidian 的 wikilink 按基名解析，不同目录里的同名文件会让链接有歧义，所以整座库共用一个分配器。
 */
export class NameAllocator {
  private used = new Set<string>()

  take(base: string): string {
    let name = base
    for (let n = 2; this.used.has(name.toLowerCase()); n++) name = `${base} (${n})`
    this.used.add(name.toLowerCase())
    return name
  }
}
