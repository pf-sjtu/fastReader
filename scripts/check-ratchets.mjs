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
const REQUIRED_WEB_INCLUDE = 'src/**/*.{ts,tsx}'
const ALLOWED_WEB_EXCLUDES = new Set(['**/*.d.ts', 'src/cli/**', 'tests/tour/**'])
const MAX_FILE_LIMIT = 400

function parseTs(source, file) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  if (tree.parseDiagnostics.length) throw new Error(`${file}: TypeScript 语法有误`)
  return tree
}

function propNameText(prop, tree) {
  if (!prop.name) return null
  if (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) return prop.name.text
  if (ts.isComputedPropertyName(prop.name)) throw new Error(`禁止使用计算属性名: ${prop.getText(tree)}`)
  return null
}

function assertStrictObject(node, label, tree) {
  if (!ts.isObjectLiteralExpression(node)) throw new Error(`${label} 必须是对象字面量`)
  const seen = new Map()
  for (const prop of node.properties) {
    if (ts.isSpreadAssignment(prop)) throw new Error(`${label} 禁止使用展开覆盖 (${prop.getText(tree)})`)
    if (!ts.isPropertyAssignment(prop)) throw new Error(`${label} 只允许显式键值属性`)
    const key = propNameText(prop, tree)
    if (!key) throw new Error(`${label} 属性名无效`)
    if (seen.has(key)) throw new Error(`${label}: 重复属性 ${key}`)
    seen.set(key, prop.initializer)
  }
  return seen
}

function unwrapFreeze(node) {
  if (
    node &&
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === 'Object' &&
    node.expression.name.text === 'freeze' &&
    node.arguments.length === 1
  ) {
    return node.arguments[0]
  }
  return node
}

function stringArray(node, label) {
  if (!node || !ts.isArrayLiteralExpression(node)) throw new Error(`${label} 必须是字符串数组字面量`)
  return node.elements.map((el) => {
    if (!ts.isStringLiteral(el)) throw new Error(`${label} 只接受显式字符串元素`)
    return el.text
  })
}

/** 固定门槛保存在可静态比对的字面量中。遇到无法读取的配置直接报错。 */
function numericTable(node, label, allowMissing, tree) {
  const unwrapped = unwrapFreeze(node)
  if (!unwrapped && allowMissing) return {}
  const props = assertStrictObject(unwrapped, label, tree)
  const entries = new Map()
  for (const [key, init] of props) {
    if (!ts.isNumericLiteral(init)) throw new Error(`${label} 只接受显式数值`)
    const value = Number(init.text)
    if (!Number.isFinite(value)) throw new Error(`${label}: 无效值 ${key}`)
    entries.set(key, value)
  }
  return Object.fromEntries(entries)
}

function findUniqueProperty(tree, file, name) {
  const matches = []
  function visit(node) {
    if (ts.isPropertyAssignment(node) && propNameText(node, tree) === name) matches.push(node.initializer)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  if (matches.length > 1) throw new Error(`${file}: ${name} 定义重复`)
  return matches[0]
}

function findUniqueVar(tree, file, name) {
  const matches = []
  function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) {
      const list = node.parent
      if (ts.isVariableDeclarationList(list) && !(list.flags & ts.NodeFlags.Const)) {
        throw new Error(`${file}: ${name} 必须用 const 声明`)
      }
      matches.push(node.initializer)
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  if (matches.length > 1) throw new Error(`${file}: ${name} 定义重复`)
  return matches[0]
}

/** 禁止对受保护的 EXEMPT / LIMIT 变量进行任何初始化后修改。 */
function assertNoMutation(tree, file, names) {
  const isTarget = (expr) => {
    if (!expr) return false
    if (ts.isIdentifier(expr)) return names.has(expr.text)
    if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) return isTarget(expr.expression)
    return false
  }
  function visit(node) {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && isTarget(node.left)) {
      throw new Error(`${file}: 禁止修改只读守卫配置 (${node.getText(tree)})`)
    }
    if (ts.isDeleteExpression(node) && isTarget(node.expression)) {
      throw new Error(`${file}: 禁止删除只读守卫配置 (${node.getText(tree)})`)
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression)) {
      const obj = node.expression.expression.text
      const method = node.expression.name.text
      const mutator = (obj === 'Object' && ['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf'].includes(method)) ||
        (obj === 'Reflect' && ['set', 'defineProperty', 'deleteProperty'].includes(method))
      if (mutator && node.arguments.length > 0 && isTarget(node.arguments[0])) {
        throw new Error(`${file}: 禁止通过 ${obj}.${method} 修改守卫配置`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
}

/** 轻量标准 TOML 扫描器：正确跳过多行/单行字符串与注释，解析表头与键值。 */
function parseTomlTables(source, file) {
  const tables = new Map()
  let section = ''
  let i = 0
  const n = source.length

  const skipSpaces = () => { while (i < n && (source[i] === ' ' || source[i] === '\t')) i++ }
  const skipLineRest = () => { while (i < n && source[i] !== '\n') i++; if (i < n) i++ }

  function readQuoted(quote) {
    const triple = source.slice(i, i + 3) === quote.repeat(3)
    i += triple ? 3 : 1
    let out = ''
    while (i < n) {
      if (triple && source.slice(i, i + 3) === quote.repeat(3)) { i += 3; return out }
      if (!triple && source[i] === quote) { i++; return out }
      if (!triple && (source[i] === '\n' || source[i] === '\r')) throw new Error(`${file}: TOML 字符串未闭合`)
      if (quote === '"' && source[i] === '\\' && i + 1 < n) { out += source[i + 1]; i += 2; continue }
      out += source[i++]
    }
    throw new Error(`${file}: TOML 字符串未闭合`)
  }

  function readKeyPart() {
    skipSpaces()
    if (source[i] === '"' || source[i] === "'") return readQuoted(source[i])
    const start = i
    while (i < n && /[A-Za-z0-9_-]/.test(source[i])) i++
    if (i === start) throw new Error(`${file}: TOML 键名无效`)
    return source.slice(start, i)
  }

  function readValue() {
    skipSpaces()
    if (source[i] === '"' || source[i] === "'") return readQuoted(source[i])
    if (source[i] === '[') {
      i++
      const arr = []
      while (i < n) {
        while (i < n && /[\s,]/.test(source[i])) i++
        if (source[i] === '#') { skipLineRest(); continue }
        if (source[i] === ']') { i++; return arr }
        arr.push(readValue())
      }
      throw new Error(`${file}: TOML 数组未闭合`)
    }
    if (source[i] === '{') {
      let depth = 1
      i++
      while (i < n && depth > 0) {
        if (source[i] === '"' || source[i] === "'") readQuoted(source[i])
        else if (source[i] === '{') { depth++; i++ }
        else if (source[i] === '}') { depth--; i++ }
        else i++
      }
      return '{}'
    }
    const start = i
    while (i < n && source[i] !== '\n' && source[i] !== '\r' && source[i] !== '#' && source[i] !== ',' && source[i] !== ']') i++
    return source.slice(start, i).trim()
  }

  while (i < n) {
    skipSpaces()
    if (i >= n) break
    if (source[i] === '\r' || source[i] === '\n') { i++; continue }
    if (source[i] === '#') { skipLineRest(); continue }
    if (source[i] === '[') {
      const arrayTable = source[i + 1] === '['
      i += arrayTable ? 2 : 1
      const parts = [readKeyPart()]
      while (true) {
        skipSpaces()
        if (source[i] === '.') { i++; parts.push(readKeyPart()) }
        else break
      }
      skipSpaces()
      if (arrayTable ? source.slice(i, i + 2) !== ']]' : source[i] !== ']') throw new Error(`${file}: TOML 表头未闭合`)
      i += arrayTable ? 2 : 1
      section = parts.join('.')
      skipLineRest()
      continue
    }
    const keyParts = [readKeyPart()]
    while (true) {
      skipSpaces()
      if (source[i] === '.') { i++; keyParts.push(readKeyPart()) }
      else break
    }
    skipSpaces()
    if (source[i] !== '=') { skipLineRest(); continue }
    i++
    const val = readValue()
    const fullTable = keyParts.length > 1 ? [section, ...keyParts.slice(0, -1)].filter(Boolean).join('.') : section
    const key = keyParts[keyParts.length - 1]
    if (!tables.has(fullTable)) tables.set(fullTable, new Map())
    const bucket = tables.get(fullTable)
    if (bucket.has(key)) throw new Error(`${file}: [${fullTable}] 重复键 ${key}`)
    bucket.set(key, val)
    skipSpaces()
    if (source[i] === '#') skipLineRest()
    else if (source[i] === '\r' || source[i] === '\n') i++
  }
  return tables
}

function readWebCoverage(source, baseline) {
  const tree = parseTs(source, WEB)
  const testNode = findUniqueProperty(tree, WEB, 'test')
  if (!testNode) {
    if (baseline) return {}
    throw new Error(`${WEB}: 缺少 test 配置`)
  }
  const testProps = assertStrictObject(testNode, `${WEB} test`, tree)
  const coverageNode = testProps.get('coverage')
  if (!coverageNode) {
    if (baseline) return {}
    throw new Error(`${WEB}: 缺少 test.coverage 配置`)
  }
  const coverageProps = assertStrictObject(coverageNode, `${WEB} test.coverage`, tree)
  const thresholdsNode = coverageProps.get('thresholds')
  const web = numericTable(thresholdsNode, `${WEB} coverage.thresholds`, baseline, tree)
  if (thresholdsNode && (Object.keys(web).length !== COVERAGE_METRICS.length ||
    COVERAGE_METRICS.some((metric) => !Object.hasOwn(web, metric) || web[metric] > 100))) {
    throw new Error(`${WEB}: coverage.thresholds 必须包含四项全局覆盖率百分比`)
  }
  if (!baseline) {
    const include = stringArray(coverageProps.get('include'), `${WEB} coverage.include`)
    if (!include.includes(REQUIRED_WEB_INCLUDE)) {
      throw new Error(`${WEB}: coverage.include 必须包含 ${REQUIRED_WEB_INCLUDE}`)
    }
    if (coverageProps.has('exclude')) {
      const exclude = stringArray(coverageProps.get('exclude'), `${WEB} coverage.exclude`)
      const extra = exclude.filter((pat) => !ALLOWED_WEB_EXCLUDES.has(pat))
      if (extra.length) throw new Error(`${WEB}: coverage.exclude 禁止新增排除范围 (${extra.join(', ')})`)
    }
  }
  return web
}

function readCliCoverage(source, baseline) {
  const tables = parseTomlTables(source, CLI)
  const report = tables.get('tool.coverage.report')
  const run = tables.get('tool.coverage.run')
  const raw = report?.get('fail_under')
  const num = typeof raw === 'string' && /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) : undefined
  if ((!baseline && num === undefined) || (num !== undefined && num > 100)) {
    throw new Error(`${CLI}: [tool.coverage.report] 必须定义有效的 fail_under`)
  }
  if (!baseline) {
    const sources = run?.get('source')
    if (!Array.isArray(sources) || !sources.includes('src/cli')) {
      throw new Error(`${CLI}: [tool.coverage.run] source 必须包含 src/cli`)
    }
  }
  return num === undefined ? {} : { fail_under: num }
}

function readExemptions(source, file, baseline, present, checkLimit = false) {
  if (baseline && !present) return { table: {}, limit: undefined }
  const tree = parseTs(source, file)
  assertNoMutation(tree, file, new Set(checkLimit ? ['EXEMPT', 'LIMIT'] : ['EXEMPT']))
  const exemptNode = findUniqueVar(tree, file, 'EXEMPT')
  const table = numericTable(exemptNode, `${file} EXEMPT`, false, tree)
  let limit
  if (checkLimit) {
    const limitNode = findUniqueVar(tree, file, 'LIMIT')
    if (limitNode) {
      if (!ts.isNumericLiteral(limitNode)) throw new Error(`${file}: LIMIT 必须是显式数值`)
      limit = Number(limitNode.text)
      if (!baseline && limit > MAX_FILE_LIMIT) throw new Error(`${file}: LIMIT 不可超过 ${MAX_FILE_LIMIT} (${limit})`)
    } else if (!baseline) {
      throw new Error(`${file}: 缺少 const LIMIT = 400`)
    }
  }
  return { table, limit }
}

function readSettings(files, baseline) {
  const web = readWebCoverage(files[WEB] ?? '', baseline)
  const cli = readCliCoverage(files[CLI] ?? '', baseline)
  const size = readExemptions(files[SIZES] ?? '', SIZES, baseline, Object.hasOwn(files, SIZES), true)
  const a11y = readExemptions(files[A11Y] ?? '', A11Y, baseline, Object.hasOwn(files, A11Y), false)
  return { web, cli, sizes: size.table, limit: size.limit, a11y: a11y.table }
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
  if (before.limit !== undefined && after.limit !== undefined && after.limit > before.limit) {
    errors.push(`${SIZES}: LIMIT 放宽 (${before.limit} → ${after.limit})`)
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

function resolveBaselineRef(git) {
  const event = process.env.GITHUB_EVENT_NAME ?? ''
  const beforeSha = process.env.GITHUB_EVENT_BEFORE ?? ''
  const isMasterPush = event === 'push' && process.env.GITHUB_REF === 'refs/heads/master'
  if (isMasterPush) {
    if (/^[0-9a-f]{40}$/i.test(beforeSha) && !/^0+$/.test(beforeSha)) {
      try {
        git('cat-file', '-e', `${beforeSha}^{commit}`)
        return beforeSha
      } catch {
        return null
      }
    }
    return null
  }
  const hasOriginMaster = Boolean(git('for-each-ref', '--format=%(refname)', `refs/remotes/${BASE}`))
  if (!hasOriginMaster) {
    if (event.startsWith('pull_request')) throw new Error(`找不到 PR 棘轮基准 ${BASE}`)
    return null
  }
  if (git('branch', '--show-current') === 'master' && git('rev-parse', 'HEAD') === git('rev-parse', BASE)) {
    return null
  }
  return BASE
}

function main() {
  const cwd = fileURLToPath(new URL('..', import.meta.url))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()
  const current = Object.fromEntries(FILES.map((file) => [file, readFileSync(resolve(cwd, file), 'utf8')]))
  const baseRef = resolveBaselineRef(git)
  if (!baseRef) {
    readSettings(current, false)
    console.log('当前即为棘轮基准，已检查配置格式与只读守卫')
    return
  }
  const tracked = new Set(git('ls-tree', '--name-only', '-r', baseRef, '--', ...FILES).split(/\r?\n/))
  const base = Object.fromEntries(FILES.filter((file) => tracked.has(file)).map((file) => [file, git('show', `${baseRef}:${file}`)]))
  const errors = compareRatchets(base, current)
  if (errors.length) throw new Error(errors.join('\n'))
  console.log(`棘轮检查通过（基准 ${baseRef}）`)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
