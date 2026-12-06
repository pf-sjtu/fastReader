/**
 * YAML frontmatter 序列化（纯函数，不依赖 `yaml` 包）。
 *
 * 字段只有字符串、数字与字符串列表：字符串一律写成 JSON 字符串（YAML 1.2 兼容，冒号 / 引号 / `#` 都不会破坏解析），
 * 列表写成流式 `["a", "b"]`；值为空（空串、空列表、undefined）的字段省略，而不是写空值。
 */

export type FmValue = string | number | readonly string[] | null | undefined

export function frontmatter(fields: readonly (readonly [string, FmValue])[]): string {
  const lines: string[] = []
  for (const [key, value] of fields) {
    if (value === undefined || value === null) continue
    if (typeof value === 'number') {
      if (Number.isFinite(value)) lines.push(`${key}: ${value}`)
    } else if (typeof value === 'string') {
      if (value.trim()) lines.push(`${key}: ${JSON.stringify(value)}`)
    } else {
      const items = value.filter((v) => v.trim())
      if (items.length) lines.push(`${key}: [${items.map((v) => JSON.stringify(v)).join(', ')}]`)
    }
  }
  return `---\n${lines.join('\n')}\n---\n`
}

/** 毫秒时间戳 → ISO 8601 带本机时区偏移（如 `2026-12-04T00:52:00+08:00`） */
export function isoWithOffset(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, '0')
  const off = -d.getTimezoneOffset()
  const sign = off >= 0 ? '+' : '-'
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`
  )
}
