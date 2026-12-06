import { globSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const LIMIT = 400

// 拆到 400 行以内时移除对应条目。登记上限只降不升（存量 20 个超限文件已全部拆完清零）。
const EXEMPT: Record<string, number> = Object.freeze({})

const lineCount = (source: string) =>
  source.length === 0 ? 0 : source.replace(/(?:\r\n|\r|\n|\u2028|\u2029)$/, '').split(/\r\n|\r|\n|\u2028|\u2029/).length

function checkSizes(files: Record<string, number>, exempt: Record<string, number>): string[] {
  const errors: string[] = []
  for (const [file, lines] of Object.entries(files)) {
    const registered = Object.hasOwn(exempt, file) ? exempt[file] : undefined
    if (registered === undefined && lines > LIMIT) {
      errors.push(`${file}: ${lines} 行，超过上限 ${LIMIT}`)
    } else if (registered !== undefined && lines <= LIMIT) {
      errors.push(`${file}: 已降至 ${lines} 行，请移除例外`)
    } else if (registered !== undefined && lines > registered) {
      errors.push(`${file}: ${lines} 行，登记 ${registered} 行，例外文件只许变短`)
    }
  }
  for (const file of Object.keys(exempt)) {
    if (!Object.hasOwn(files, file)) errors.push(`${file}: 文件不存在，请清理例外`)
  }
  return errors
}

describe('源文件行数守卫', () => {
  it('源文件符合 400 行上限或存量登记', () => {
    const files = globSync('src/**/*.{ts,tsx}').filter((file) => !file.endsWith('.d.ts')).sort()
    const counts = Object.fromEntries(files.map((file) => [file.replaceAll('\\', '/'), lineCount(readFileSync(file, 'utf8'))]))
    const errors = checkSizes(counts, EXEMPT)
    expect(errors, errors.join('\n')).toEqual([])
  })

  it('按 TypeScript 换行规则计行数（LF/CRLF/CR/U+2028/U+2029 及无尾换行均计入）', () => {
    expect(lineCount('一\r\n二\n三')).toBe(3)
    expect(lineCount('一\r二\r三')).toBe(3)
    expect(lineCount('一\u2028二\u2029三')).toBe(3)
    expect(lineCount('一\n二\n')).toBe(2)
    expect(lineCount('一\r二\r')).toBe(2)
    expect(lineCount('')).toBe(0)
    const noTrailingLf401 = Array.from({ length: 401 }, (_, i) => `const x${i} = ${i}`).join('\n')
    const crOnly401 = Array.from({ length: 401 }, (_, i) => `const x${i} = ${i}`).join('\r')
    const ls401 = Array.from({ length: 401 }, (_, i) => `const x${i} = ${i}`).join('\u2028')
    const ps401 = Array.from({ length: 401 }, (_, i) => `const x${i} = ${i}`).join('\u2029')
    expect(lineCount(noTrailingLf401)).toBe(401)
    expect(lineCount(crOnly401)).toBe(401)
    expect(lineCount(ls401)).toBe(401)
    expect(lineCount(ps401)).toBe(401)
    expect(checkSizes({
      'src/noLf.ts': lineCount(noTrailingLf401),
      'src/cr.ts': lineCount(crOnly401),
      'src/ls.ts': lineCount(ls401),
      'src/ps.ts': lineCount(ps401),
    }, {})).toEqual([
      'src/noLf.ts: 401 行，超过上限 400',
      'src/cr.ts: 401 行，超过上限 400',
      'src/ls.ts: 401 行，超过上限 400',
      'src/ps.ts: 401 行，超过上限 400',
    ])
  })

  it.each([
    { files: { 'a.ts': 401 }, exempt: {}, message: 'a.ts: 401 行，超过上限 400' },
    { files: { 'a.ts': 430 }, exempt: { 'a.ts': 420 }, message: 'a.ts: 430 行，登记 420 行，例外文件只许变短' },
    { files: { 'a.ts': 400 }, exempt: { 'a.ts': 420 }, message: 'a.ts: 已降至 400 行，请移除例外' },
    { files: {}, exempt: { 'a.ts': 420 }, message: 'a.ts: 文件不存在，请清理例外' },
  ] as { files: Record<string, number>; exempt: Record<string, number>; message: string }[])('$message', ({ files, exempt, message }) => {
    expect(checkSizes(files, exempt)).toEqual([message])
  })
})
