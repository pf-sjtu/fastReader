// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { compareRatchets } from '../scripts/check-ratchets.mjs'

function settings({
  lines = 70,
  cli = 93,
  limit = 400,
  sizes = "'src/a.ts': 410, 'src/b.ts': 420",
  a11y = "'library/label': 3",
} = {}) {
  return {
    'vitest.config.ts': `export default { test: { coverage: {
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['**/*.d.ts', 'src/cli/**', 'tests/tour/**'],
      thresholds: { lines: ${lines}, branches: 55, functions: 62, statements: 71 },
    } } }`,
    'pyproject.toml': `[tool.coverage.run]\nsource = ["src/cli"]\n[tool.coverage.report]\nfail_under = ${cli} # 说明\n[another.table]\nfail_under = 10\n`,
    'tests/fileSize.test.ts': `const LIMIT = ${limit}\nconst EXEMPT: Record<string, number> = Object.freeze({ ${sizes} })`,
    'tests/a11ySmoke.test.tsx': `const EXEMPT: Record<string, number> = Object.freeze({ ${a11y} })`,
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
    expect(compareRatchets({ 'tests/fileSize.test.ts': 'const LIMIT = 400\nconst EXEMPT = {}' }, settings())).toEqual([
      'tests/fileSize.test.ts: 新增例外 src/a.ts',
      'tests/fileSize.test.ts: 新增例外 src/b.ts',
    ])
  })

  it('拦截展开覆盖、缩小覆盖率分母、TOML 多行字符串诱饵、放宽 LIMIT 与运行期篡改 EXEMPT', () => {
    const base = settings()
    // 1) vitest.config.ts 展开覆盖与缩小 include / 扩大 exclude
    expect(() => compareRatchets(base, {
      ...base,
      'vitest.config.ts': `const low = { lines: 1, branches: 1, functions: 1, statements: 1 }
export default { test: { coverage: { include: ['src/**/*.{ts,tsx}'], thresholds: { lines: 70, branches: 55, functions: 62, statements: 71, ...low } } } }`,
    })).toThrow('展开覆盖')
    expect(() => compareRatchets(base, {
      ...base,
      'vitest.config.ts': `export default { test: { coverage: { include: ['src/utils/resultStatus.ts'], thresholds: { lines: 70, branches: 55, functions: 62, statements: 71 } } } }`,
    })).toThrow('coverage.include')
    expect(() => compareRatchets(base, {
      ...base,
      'vitest.config.ts': `export default { test: { coverage: { include: ['src/**/*.{ts,tsx}'], exclude: ['src/services/**'], thresholds: { lines: 70, branches: 55, functions: 62, statements: 71 } } } }`,
    })).toThrow('coverage.exclude')

    // 2) TOML 多行字符串诱饵不能伪造 fail_under；合法带空格/引号表头应正确解析
    const decoyToml = `desc = """\n[tool.coverage.report]\nfail_under = 93\n"""\n[tool.coverage.run]\nsource = ["src/cli"]\n[tool.coverage.report]\nfail_under = 1\n`
    expect(compareRatchets(base, { ...base, 'pyproject.toml': decoyToml })).toEqual([
      'pyproject.toml: fail_under 降低 (93 → 1)',
    ])
    const quotedHeaderToml = `[ tool . "coverage" . run ]\nsource = ["src/cli"]\n[ tool . "coverage" . report ]\nfail_under = 93\n`
    expect(compareRatchets(base, { ...base, 'pyproject.toml': quotedHeaderToml })).toEqual([])

    // 3) 放宽 LIMIT 或初始化后篡改 EXEMPT
    expect(() => compareRatchets(base, settings({ limit: 500 }))).toThrow('LIMIT')
    expect(() => compareRatchets(base, {
      ...base,
      'tests/fileSize.test.ts': "const LIMIT = 400\nconst EXEMPT: Record<string, number> = {}\nEXEMPT['src/huge.ts'] = 999",
    })).toThrow('禁止修改只读守卫配置')
    expect(() => compareRatchets(base, {
      ...base,
      'tests/a11ySmoke.test.tsx': "const EXEMPT: Record<string, number> = {}\nObject.assign(EXEMPT, { 'login/label': 5 })",
    })).toThrow('Object.assign')
  })
})
