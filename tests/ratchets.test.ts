// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { compareRatchets } from '../scripts/check-ratchets.mjs'

function settings({ lines = 70, cli = 93, sizes = "'src/a.ts': 410, 'src/b.ts': 420", a11y = "'library/label': 3" } = {}) {
  return {
    'vitest.config.ts': `export default { test: { coverage: { thresholds: {
      lines: ${lines}, branches: 55, functions: 62, statements: 71,
    } } } }`,
    'pyproject.toml': `[tool.coverage.report]\nfail_under = ${cli} # 说明\n[another.table]\nfail_under = 10\n`,
    'tests/fileSize.test.ts': `const EXEMPT: Record<string, number> = { ${sizes} }`,
    'tests/a11ySmoke.test.tsx': `const EXEMPT: Record<string, number> = { ${a11y} }`,
  }
}

describe('质量门禁棘轮', () => {
  it('逐项拦截阈值降低、例外变大及新增例外', () => {
    const changed = settings({
      lines: 69,
      cli: 92,
      sizes: "'src/a.ts': 411, 'src/c.ts': 450",
      a11y: "'library/label': 4, 'workspace/button-name': 1",
    })
    expect(compareRatchets(settings(), changed)).toEqual([
      'vitest.config.ts: lines 降低 (70 → 69)',
      'pyproject.toml: fail_under 降低 (93 → 92)',
      'tests/fileSize.test.ts: 例外 src/a.ts 增加 (410 → 411)',
      'tests/fileSize.test.ts: 新增例外 src/c.ts',
      'tests/a11ySmoke.test.tsx: 例外 library/label 增加 (3 → 4)',
      'tests/a11ySmoke.test.tsx: 新增例外 workspace/button-name',
    ])
  })

  it('允许覆盖率提高与缩减例外', () => {
    expect(compareRatchets(settings(), settings({ lines: 71, cli: 94, sizes: "'src/a.ts': 409", a11y: "'library/label': 2" }))).toEqual([])
    expect(compareRatchets(settings(), settings({ sizes: '', a11y: '' }))).toEqual([])
  })

  it('首次加入任何一项检查可建立基线', () => {
    expect(compareRatchets({ 'vitest.config.ts': 'export default {}', 'pyproject.toml': '[tool.coverage.run]\n' }, settings())).toEqual([])
    expect(compareRatchets({ 'tests/fileSize.test.ts': 'const EXEMPT = {}' }, settings())).toEqual([
      'tests/fileSize.test.ts: 新增例外 src/a.ts',
      'tests/fileSize.test.ts: 新增例外 src/b.ts',
    ])
  })

  it('移除覆盖率阈值或用动态对象代替例外表都会失败', () => {
    const base = settings()
    expect(() => compareRatchets(base, { ...base, 'vitest.config.ts': 'export default {}' })).toThrow('coverage.thresholds')
    expect(() => compareRatchets(base, { ...base, 'pyproject.toml': '[other]\nfail_under = 93' })).toThrow('fail_under')
    expect(() => compareRatchets(base, { ...base, 'tests/fileSize.test.ts': 'const EXEMPT = getExempt()' })).toThrow('EXEMPT')
  })
})
