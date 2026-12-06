import { globSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const LIMIT = 400

// 拆到 400 行以内时移除对应条目。登记上限只降不升（存量 20 个超限文件已全部拆完清零）。
const EXEMPT: Record<string, number> = {}

const lineCount = (source: string) => source.match(/\n/g)?.length ?? 0

function checkSizes(files: Record<string, number>, exempt: Record<string, number>): string[] {
  const errors: string[] = []
  for (const [file, lines] of Object.entries(files)) {
    const registered = exempt[file]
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

  it('与 wc -l 同样只计换行符', () => {
    expect(lineCount('一\r\n二\n三')).toBe(2)
    expect(lineCount('')).toBe(0)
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
