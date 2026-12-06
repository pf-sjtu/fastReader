import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

const BASE = 'origin/master'
const WEB = 'vitest.config.ts'
const CLI = 'pyproject.toml'
const SIZES = 'tests/fileSize.test.ts'
const A11Y = 'tests/a11ySmoke.test.tsx'
const FILES = [WEB, CLI, SIZES, A11Y]
const COVERAGE_METRICS = ['lines', 'branches', 'functions', 'statements']

function findInitializer(source, file, name, isMatch) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  if (tree.parseDiagnostics.length) throw new Error(`${file}: TypeScript 语法有误`)
  const matches = []
  function visit(node) {
    if (isMatch(node) && node.name.getText(tree).replace(/^['"]|['"]$/g, '') === name) matches.push(node.initializer)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  if (matches.length > 1) throw new Error(`${file}: ${name} 定义重复`)
  return matches[0]
}

/** 固定门槛保存在可静态比对的字面量中。遇到无法读取的配置直接报错。 */
function numericTable(node, label, allowMissing) {
  if (!node && allowMissing) return {}
  if (!node || !ts.isObjectLiteralExpression(node)) throw new Error(`${label} 必须是对象字面量`)
  const entries = new Map()
  for (const prop of node.properties) {
    if (!ts.isPropertyAssignment(prop) || !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) ||
      !ts.isNumericLiteral(prop.initializer)) throw new Error(`${label} 只接受显式数值`)
    const key = prop.name.text
    const value = Number(prop.initializer.text)
    if (entries.has(key) || !Number.isFinite(value)) throw new Error(`${label}: 重复或无效值 ${key}`)
    entries.set(key, value)
  }
  return Object.fromEntries(entries)
}

function readSettings(files, baseline) {
  const coverage = findInitializer(files[WEB] ?? '', WEB, 'coverage', ts.isPropertyAssignment)
  const thresholdProps = coverage && ts.isObjectLiteralExpression(coverage)
    ? coverage.properties.filter((prop) => prop.name?.getText().replace(/^['"]|['"]$/g, '') === 'thresholds')
    : []
  if (thresholdProps.length > 1) throw new Error(`${WEB}: coverage.thresholds 定义重复`)
  const thresholdProp = thresholdProps[0]
  const thresholds = thresholdProp && ts.isPropertyAssignment(thresholdProp) ? thresholdProp.initializer : undefined
  const web = numericTable(thresholds, `${WEB} coverage.thresholds`, baseline)
  if (thresholds && (Object.keys(web).length !== COVERAGE_METRICS.length ||
    COVERAGE_METRICS.some((metric) => !Object.hasOwn(web, metric) || web[metric] > 100))) {
    throw new Error(`${WEB}: coverage.thresholds 必须包含四项全局覆盖率百分比`)
  }

  const report = (files[CLI] ?? '').match(/^\[tool\.coverage\.report\][^\S\r\n]*(?:#[^\r\n]*)?\r?\n((?:(?!^\[)[\s\S])*)/m)?.[1]
  const cli = report?.match(/^\s*fail_under\s*=\s*(\d+(?:\.\d+)?)[^\S\r\n]*(?:#[^\r\n]*)?$/m)?.[1]
  if ((!baseline && cli === undefined) || (cli !== undefined && Number(cli) > 100)) {
    throw new Error(`${CLI}: [tool.coverage.report] 必须定义有效的 fail_under`)
  }

  const exceptions = (file) => numericTable(
    findInitializer(files[file] ?? '', file, 'EXEMPT', ts.isVariableDeclaration),
    `${file} EXEMPT`,
    baseline && !Object.hasOwn(files, file),
  )
  return { web, cli: cli === undefined ? {} : { fail_under: Number(cli) }, sizes: exceptions(SIZES), a11y: exceptions(A11Y) }
}

export function compareRatchets(baseFiles, currentFiles) {
  const before = readSettings(baseFiles, true)
  const after = readSettings(currentFiles, false)
  const errors = []
  for (const [label, section] of [[WEB, 'web'], [CLI, 'cli']]) {
    for (const [metric, value] of Object.entries(before[section])) {
      if (after[section][metric] < value) errors.push(`${label}: ${metric} 降低 (${value} → ${after[section][metric]})`)
    }
  }
  for (const [file, section] of [[SIZES, 'sizes'], [A11Y, 'a11y']]) {
    if (!Object.hasOwn(baseFiles, file)) continue // 首次引入由实际守卫验证
    for (const [key, value] of Object.entries(after[section])) {
      if (!Object.hasOwn(before[section], key)) errors.push(`${file}: 新增例外 ${key}`)
      else if (value > before[section][key]) errors.push(`${file}: 例外 ${key} 增加 (${before[section][key]} → ${value})`)
    }
  }
  return errors
}

function main() {
  const cwd = fileURLToPath(new URL('..', import.meta.url))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()
  const onMaster = git('branch', '--show-current') === 'master' ||
    (process.env.GITHUB_EVENT_NAME === 'push' && process.env.GITHUB_REF === 'refs/heads/master')
  const current = Object.fromEntries(FILES.map((file) => [file, readFileSync(resolve(cwd, file), 'utf8')]))
  if (onMaster || !git('for-each-ref', '--format=%(refname)', `refs/remotes/${BASE}`)) {
    readSettings(current, false)
    if (!onMaster && process.env.GITHUB_EVENT_NAME?.startsWith('pull_request')) throw new Error(`找不到 PR 棘轮基准 ${BASE}`)
    console.log(onMaster ? 'master 已是棘轮基准' : `本地没有 ${BASE}，已检查当前配置格式`)
    return
  }
  const tracked = new Set(git('ls-tree', '--name-only', '-r', BASE, '--', ...FILES).split(/\r?\n/))
  const base = Object.fromEntries(FILES.filter((file) => tracked.has(file)).map((file) => [file, git('show', `${BASE}:${file}`)]))
  const errors = compareRatchets(base, current)
  if (errors.length) throw new Error(errors.join('\n'))
  console.log(`棘轮检查通过（基准 ${BASE}）`)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
