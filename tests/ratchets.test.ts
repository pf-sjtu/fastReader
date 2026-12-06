// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { compareRatchets, resolveBaselineRef, verifyResolvedWebCoverage } from '../scripts/check-ratchets.mjs'

function settings({
  lines = 70,
  cli = 93,
  limit = 400,
  sizes = "'src/a.ts': 410, 'src/b.ts': 420",
  a11y = "'library/label': 3",
} = {}) {
  return {
    'vitest.config.ts': `import viteConfig from './vite.config'
export default mergeConfig(viteConfig, defineConfig({
      resolve: { alias: { ['@ssshooter/epubjs']: '/abs/path' } },
      test: { coverage: {
        include: ['src/**/*.{ts,tsx}'],
        exclude: ['**/*.d.ts', 'src/cli/**', 'tests/tour/**'],
        thresholds: { lines: ${lines}, branches: 55, functions: 62, statements: 71 },
      } },
    }))`,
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

  it('允许覆盖率提高、缩减例外、合法非 test 计算键名与 TOML 下划线数值', () => {
    expect(compareRatchets(settings(), settings({ lines: 71, cli: 94, sizes: "'src/a.ts': 409", a11y: "'library/label': 2" }))).toEqual([])
    expect(compareRatchets(settings(), settings({ sizes: '', a11y: '' }))).toEqual([])
    const underscoreToml = `[tool.coverage.run]\nsource = ["src/cli"]\n[tool.coverage.report]\nfail_under = 9_3\n`
    expect(compareRatchets(settings(), { ...settings(), 'pyproject.toml': underscoreToml })).toEqual([])
  })

  it('首次加入任何一项检查可建立基线', () => {
    expect(compareRatchets({ 'vitest.config.ts': 'export default {}', 'pyproject.toml': '[tool.coverage.run]\n' }, settings())).toEqual([])
    expect(compareRatchets({ 'tests/fileSize.test.ts': 'const LIMIT = 400\nconst EXEMPT = {}' }, settings())).toEqual([
      'tests/fileSize.test.ts: 新增例外 src/a.ts',
      'tests/fileSize.test.ts: 新增例外 src/b.ts',
    ])
  })

  it('拦截前端顶层/内层展开覆盖、缩小分母与非标准 mergeConfig', () => {
    const base = settings()
    expect(() => compareRatchets(base, {
      ...base,
      'vitest.config.ts': `import viteConfig from './vite.config'
export default mergeConfig(viteConfig, defineConfig({
        test: { coverage: { include: ['src/**/*.{ts,tsx}'], thresholds: { lines: 70, branches: 55, functions: 62, statements: 71 } } },
        ...JSON.parse('{"test":{"coverage":{"include":["src/utils/resultStatus.ts"],"thresholds":{"lines":1,"branches":1,"functions":1,"statements":1}}}}'),
      }))`,
    })).toThrow('顶层配置禁止使用展开覆盖')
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
      'vitest.config.ts': `export default { test: { coverage: { include: ['src/**/*.{ts,tsx}', '!src/services/**'], thresholds: { lines: 70, branches: 55, functions: 62, statements: 71 } } } }`,
    })).toThrow('否定排除模式')
    expect(() => compareRatchets(base, {
      ...base,
      'vitest.config.ts': `export default { test: { coverage: { include: ['src/**/*.{ts,tsx}'], exclude: ['src/services/**'], thresholds: { lines: 70, branches: 55, functions: 62, statements: 71 } } } }`,
    })).toThrow('coverage.exclude')
    expect(() => compareRatchets(base, {
      ...base,
      'vitest.config.ts': `import viteConfig from './vite.config'
export default mergeConfig(viteConfig, defineConfig({
        plugins: [{ name: 'tamper', config: () => ({ test: { coverage: { thresholds: { lines: 1 } } } }) }],
        test: { coverage: { include: ['src/**/*.{ts,tsx}'], thresholds: { lines: 70, branches: 55, functions: 62, statements: 71 } } },
      }))`,
    })).toThrow('plugins')
  })

  it('运行时核验 Vitest 合并插件后的真实生效覆盖率配置', async () => {
    await expect(verifyResolvedWebCoverage(process.cwd(), {
      lines: 84, branches: 74, functions: 80, statements: 82,
    })).resolves.toBeUndefined()
  })

  it('拦截 TOML 引号点号伪造表头、report.omit、内联表覆盖与多行字符串诱饵', () => {
    const base = settings()
    const decoyToml = `desc = """\n[tool.coverage.report]\nfail_under = 93\n"""\n[tool.coverage.run]\nsource = ["src/cli"]\n[tool.coverage.report]\nfail_under = 1\n`
    expect(compareRatchets(base, { ...base, 'pyproject.toml': decoyToml })).toEqual([
      'pyproject.toml: fail_under 降低 (93 → 1)',
    ])
    const quotedHeaderToml = `[ tool . "coverage" . run ]\nsource = ["src/cli"]\n[ tool . "coverage" . report ]\nfail_under = 93\n`
    expect(compareRatchets(base, { ...base, 'pyproject.toml': quotedHeaderToml })).toEqual([])

    const spoofedDotToml = `[tool."coverage.run"]\nsource = ["src/cli"]\n[tool."coverage.report"]\nfail_under = 93\n`
    expect(() => compareRatchets(base, { ...base, 'pyproject.toml': spoofedDotToml })).toThrow('fail_under')

    const omitToml = `[tool.coverage.run]\nsource = ["src/cli"]\n[tool.coverage.report]\nfail_under = 93\nomit = ["src/cli/ai_client.py"]\n`
    expect(() => compareRatchets(base, { ...base, 'pyproject.toml': omitToml })).toThrow('禁止配置 omit')

    const inlineLowerToml = `[tool.coverage]\nrun = { source = ["src/cli"] }\nreport = { fail_under = 10 }\n`
    expect(compareRatchets(base, { ...base, 'pyproject.toml': inlineLowerToml })).toEqual([
      'pyproject.toml: fail_under 降低 (93 → 10)',
    ])

    const escapedFailUnderToml = `[tool.coverage.run]\nsource = ["src/cli"]\n[tool.coverage.report]\n"\\fail_under" = 93\n"\\u0066ail_under" = 1\n`
    expect(compareRatchets(base, { ...base, 'pyproject.toml': escapedFailUnderToml })).toEqual([
      'pyproject.toml: fail_under 降低 (93 → 1)',
    ])

    const escapedOmitToml = `[tool.coverage.run]\nsource = ["src/cli"]\n[tool.coverage.report]\nfail_under = 93\n"\\u006fmit" = ["src/cli/*"]\n`
    expect(() => compareRatchets(base, { ...base, 'pyproject.toml': escapedOmitToml })).toThrow('禁止配置 omit')

    const noCovAddoptsToml = `[tool.pytest.ini_options]\naddopts = "-p no:cacheprovider --no-cov"\n[tool.coverage.run]\nsource = ["src/cli"]\n[tool.coverage.report]\nfail_under = 93\n`
    expect(() => compareRatchets(base, { ...base, 'pyproject.toml': noCovAddoptsToml })).toThrow('addopts')
  })

  it('拦截放宽 LIMIT、未冻结 EXEMPT、解构遮蔽 Object 及运行期篡改', () => {
    const base = settings()
    expect(() => compareRatchets(base, settings({ limit: 500 }))).toThrow('LIMIT')
    expect(() => compareRatchets(base, {
      ...base,
      'tests/fileSize.test.ts': "const LIMIT = 400\nconst EXEMPT: Record<string, number> = {}\nconst alias = EXEMPT\nalias['src/huge.ts'] = 999",
    })).toThrow('Object.freeze')
    expect(() => compareRatchets(base, {
      ...base,
      'tests/fileSize.test.ts': "const { Object } = { Object: { freeze: (x: Record<string, number>) => x } }\nconst LIMIT = 400\nconst EXEMPT = Object.freeze({})\nconst alias = EXEMPT\nalias['src/huge.ts'] = 999",
    })).toThrow('禁止遮蔽内置 Object')
    expect(() => compareRatchets(base, {
      ...base,
      'tests/fileSize.test.ts': "const LIMIT = 400\nconst EXEMPT: Record<string, number> = Object.freeze({})\nEXEMPT['src/huge.ts'] = 999",
    })).toThrow('禁止修改只读守卫配置')
    expect(() => compareRatchets(base, {
      ...base,
      'tests/a11ySmoke.test.tsx': "const EXEMPT: Record<string, number> = {}\nObject.assign(EXEMPT, { 'login/label': 5 })",
    })).toThrow('Object.assign')
  })

  it('master push 基准：不可读非零 SHA 失败，全零首次建分支显式跳过，fetch 恢复后可用', () => {
    const sha = 'a'.repeat(40)
    const zero = '0'.repeat(40)
    const env = (before) => ({ GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/master', GITHUB_EVENT_BEFORE: before })

    // 首次建分支：显式返回 null
    expect(resolveBaselineRef(() => { throw new Error('should not call git') }, env(zero))).toBeNull()

    // 非零 SHA 本地不存在且 fetch 失败：抛错阻断 CI
    expect(() => resolveBaselineRef(() => { throw new Error('missing') }, env(sha))).toThrow('无法读取 master 推送前提交')

    // 非零 SHA 首次缺失但 fetch 成功后恢复
    let fetched = false
    const gitWithFetch = (cmd) => {
      if (cmd === 'fetch') { fetched = true; return '' }
      if (cmd === 'cat-file' && fetched) return ''
      throw new Error('missing')
    }
    expect(resolveBaselineRef(gitWithFetch, env(sha))).toBe(sha)
  })
})
