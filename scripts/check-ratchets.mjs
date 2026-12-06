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
const FORBIDDEN_CLI_FILTER_KEYS = ['omit', 'include', 'exclude_lines', 'exclude_also']
const MAX_FILE_LIMIT = 400
const ZERO_SHA = '0'.repeat(40)

function parseTs(source, file) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  if (tree.parseDiagnostics.length) throw new Error(`${file}: TypeScript 语法有误`)
  return tree
}

function unwrapExpr(node) {
  let cur = node
  while (cur && (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur))) {
    cur = cur.expression
  }
  return cur
}

function propNameText(prop, tree) {
  if (!prop.name) return null
  if (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) return prop.name.text
  if (ts.isComputedPropertyName(prop.name)) throw new Error(`禁止使用计算属性名: ${prop.getText(tree)}`)
  return null
}

function assertStrictObject(node, label, tree) {
  const expr = unwrapExpr(node)
  if (!expr || !ts.isObjectLiteralExpression(expr)) throw new Error(`${label} 必须是对象字面量`)
  const seen = new Map()
  for (const prop of expr.properties) {
    if (ts.isSpreadAssignment(prop)) throw new Error(`${label} 禁止使用展开覆盖 (${prop.getText(tree)})`)
    if (!ts.isPropertyAssignment(prop)) throw new Error(`${label} 只允许显式键值属性`)
    const key = propNameText(prop, tree)
    if (!key) throw new Error(`${label} 属性名无效`)
    if (seen.has(key)) throw new Error(`${label}: 重复属性 ${key}`)
    seen.set(key, prop.initializer)
  }
  return seen
}

function unwrapFreeze(node, requireFrozen, label) {
  const expr = unwrapExpr(node)
  const isFreezeCall =
    expr &&
    ts.isCallExpression(expr) &&
    ts.isPropertyAccessExpression(expr.expression) &&
    ts.isIdentifier(expr.expression.expression) &&
    expr.expression.expression.text === 'Object' &&
    expr.expression.name.text === 'freeze' &&
    expr.arguments.length === 1
  if (isFreezeCall) return unwrapExpr(expr.arguments[0])
  if (requireFrozen) throw new Error(`${label} 必须使用 Object.freeze({...}) 冻结字面量`)
  return expr
}

function parseTsNumber(node, label) {
  const expr = unwrapExpr(node)
  if (!expr || !ts.isNumericLiteral(expr)) throw new Error(`${label} 只接受显式数值`)
  const value = Number(expr.text.replaceAll('_', ''))
  if (!Number.isFinite(value)) throw new Error(`${label}: 无效数值`)
  return value
}

function stringArray(node, label) {
  const expr = unwrapExpr(node)
  if (!expr || !ts.isArrayLiteralExpression(expr)) throw new Error(`${label} 必须是字符串数组字面量`)
  return expr.elements.map((el) => {
    const item = unwrapExpr(el)
    if (!item || !ts.isStringLiteral(item)) throw new Error(`${label} 只接受显式字符串元素`)
    return item.text
  })
}

function numericTable(node, label, { allowMissing = false, requireFrozen = false } = {}, tree) {
  if (!node && allowMissing) return {}
  const unwrapped = unwrapFreeze(node, requireFrozen, label)
  const props = assertStrictObject(unwrapped, label, tree)
  const entries = new Map()
  for (const [key, init] of props) {
    entries.set(key, parseTsNumber(init, `${label}.${key}`))
  }
  return Object.fromEntries(entries)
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

const SYSTEM_WEB_EXCLUDES = new Set([
  '**/*.{test,spec}.?(c|m)[jt]s?(x)',
  '**/virtual:*',
  '**/__x00__*',
  '**/node_modules/**',
])
const isVitestConfigExclude = (pat) =>
  SYSTEM_WEB_EXCLUDES.has(pat) ||
  /(?:^|[\\/])vitest\.config\.[cm]?[jt]s$/.test(pat) ||
  /(?:^|[\\/])vite\.config\.[cm]?[jt]s$/.test(pat)

/** 禁止对受保护的 EXEMPT / LIMIT / viteConfig 变量进行初始化后修改，且禁止以任意绑定或解构遮蔽 Object / Reflect。 */
function assertNoMutation(tree, file, names) {
  const shielded = new Set(['Object', 'Reflect'])
  const protectedAll = new Set([...names, ...shielded])
  const checkBindingName = (nameNode) => {
    if (!nameNode) return
    if (ts.isIdentifier(nameNode)) {
      if (shielded.has(nameNode.text)) throw new Error(`${file}: 禁止遮蔽内置 ${nameNode.text}`)
      return
    }
    if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
      for (const el of nameNode.elements) {
        if (ts.isBindingElement(el)) checkBindingName(el.name)
      }
    }
  }
  const hasProtectedTarget = (expr) => {
    if (!expr) return false
    if (ts.isIdentifier(expr)) return protectedAll.has(expr.text)
    if (ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) return hasProtectedTarget(expr.expression)
    if (ts.isParenthesizedExpression(expr)) return hasProtectedTarget(expr.expression)
    if (ts.isObjectLiteralExpression(expr)) {
      return expr.properties.some((p) => {
        if (ts.isShorthandPropertyAssignment(p)) return protectedAll.has(p.name.text)
        if (ts.isPropertyAssignment(p)) return hasProtectedTarget(p.initializer)
        if (ts.isSpreadAssignment(p)) return hasProtectedTarget(p.expression)
        return false
      })
    }
    if (ts.isArrayLiteralExpression(expr)) {
      return expr.elements.some((el) => hasProtectedTarget(ts.isSpreadElement(el) ? el.expression : el))
    }
    if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      return hasProtectedTarget(expr.left)
    }
    return false
  }
  function visit(node) {
    if (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) {
      checkBindingName(node.name)
    } else if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) ||
      ts.isImportSpecifier(node) || ts.isNamespaceImport(node)) && node.name) {
      checkBindingName(node.name)
    } else if (ts.isImportClause(node) && node.name) {
      checkBindingName(node.name)
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment && hasProtectedTarget(node.left)) {
      throw new Error(`${file}: 禁止修改只读守卫配置 (${node.getText(tree)})`)
    }
    if (ts.isDeleteExpression(node) && hasProtectedTarget(node.expression)) {
      throw new Error(`${file}: 禁止删除只读守卫配置 (${node.getText(tree)})`)
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression)) {
      const obj = node.expression.expression.text
      const method = node.expression.name.text
      const mutator = (obj === 'Object' && ['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf'].includes(method)) ||
        (obj === 'Reflect' && ['set', 'defineProperty', 'deleteProperty'].includes(method))
      if (mutator && node.arguments.length > 0 && hasProtectedTarget(node.arguments[0])) {
        throw new Error(`${file}: 禁止通过 ${obj}.${method} 修改守卫配置`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
}

function unwrapDefineConfig(node) {
  const expr = unwrapExpr(node)
  if (expr && ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) &&
    expr.expression.text === 'defineConfig' && expr.arguments.length === 1) {
    return unwrapExpr(expr.arguments[0])
  }
  return expr
}

/** 解析 vitest.config.ts 顶层 export default 指向的配置对象，禁止顶层展开覆盖。 */
function extractVitestRootObject(tree, baseline) {
  const exports = tree.statements.filter((stmt) => ts.isExportAssignment(stmt) && !stmt.isExportEquals)
  if (exports.length !== 1) {
    if (baseline) return null
    throw new Error(`${WEB}: 必须包含唯一的 export default 配置`)
  }
  let expr = unwrapExpr(exports[0].expression)
  if (expr && ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === 'mergeConfig') {
    if (expr.arguments.length !== 2) throw new Error(`${WEB}: mergeConfig 只允许两个参数`)
    const first = unwrapExpr(expr.arguments[0])
    if (!first || !ts.isIdentifier(first) || first.text !== 'viteConfig') {
      throw new Error(`${WEB}: mergeConfig 第一参数必须为 viteConfig`)
    }
    const hasViteImport = tree.statements.some((stmt) =>
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      /^\.\/vite\.config(?:\.[cm]?[jt]s)?$/.test(stmt.moduleSpecifier.text) &&
      stmt.importClause?.name?.text === 'viteConfig'
    )
    if (!baseline && !hasViteImport) {
      throw new Error(`${WEB}: mergeConfig 第一参数 viteConfig 必须直接导入自 ./vite.config`)
    }
    assertNoMutation(tree, WEB, new Set(['viteConfig']))
    expr = expr.arguments[1]
  }
  const root = unwrapDefineConfig(expr)
  if (!root || !ts.isObjectLiteralExpression(root)) {
    if (baseline) return null
    throw new Error(`${WEB}: export default 顶层配置必须是静态对象字面量`)
  }
  return root
}

const tableKey = (parts) => JSON.stringify(parts)

/** 标准 TOML 扫描器：用数组键隔离引号点号、展开内联表并跳过多行字符串与注释。 */
function parseTomlTables(source, file) {
  const tables = new Map()
  const definedHeaders = new Set()
  let sectionParts = []
  let i = 0
  const n = source.length

  const skipSpaces = () => { while (i < n && (source[i] === ' ' || source[i] === '\t')) i++ }
  const skipLineRest = () => { while (i < n && source[i] !== '\n') i++; if (i < n) i++ }

  function setEntry(prefixParts, key, val) {
    const tk = tableKey(prefixParts)
    if (!tables.has(tk)) tables.set(tk, new Map())
    const bucket = tables.get(tk)
    if (val && typeof val === 'object' && val.__inlineTable) {
      if (bucket.has(key)) throw new Error(`${file}: ${tk} 重复键 ${key}`)
      const nextPrefix = [...prefixParts, key]
      for (const [subParts, subVal] of val.entries) {
        setEntry([...nextPrefix, ...subParts.slice(0, -1)], subParts[subParts.length - 1], subVal)
      }
      return
    }
    if (bucket.has(key)) throw new Error(`${file}: ${tk} 重复键 ${key}`)
    bucket.set(key, val)
  }

  function readQuoted(quote) {
    const triple = source.slice(i, i + 3) === quote.repeat(3)
    i += triple ? 3 : 1
    if (triple && (source[i] === '\n' || source.slice(i, i + 2) === '\r\n')) {
      i += source[i] === '\r' ? 2 : 1
    }
    let out = ''
    const escapes = { '"': '"', '\\': '\\', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' }
    while (i < n) {
      if (triple && source.slice(i, i + 3) === quote.repeat(3)) { i += 3; return out }
      if (!triple && source[i] === quote) { i++; return out }
      if (!triple && (source[i] === '\n' || source[i] === '\r')) throw new Error(`${file}: TOML 字符串未闭合`)
      if (quote === '"' && source[i] === '\\') {
        i++
        if (i >= n) throw new Error(`${file}: TOML 转义未闭合`)
        const esc = source[i++]
        if (Object.hasOwn(escapes, esc)) { out += escapes[esc]; continue }
        if (esc === 'u' || esc === 'U') {
          const len = esc === 'u' ? 4 : 8
          const hex = source.slice(i, i + len)
          if (!new RegExp(`^[0-9a-fA-F]{${len}}$`).test(hex)) throw new Error(`${file}: TOML 非法 Unicode 转义 \\${esc}${hex}`)
          const cp = parseInt(hex, 16)
          if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) throw new Error(`${file}: TOML Unicode 码位越界`)
          out += String.fromCodePoint(cp)
          i += len
          continue
        }
        if (triple && (esc === ' ' || esc === '\t' || esc === '\r' || esc === '\n')) {
          if (esc === ' ' || esc === '\t') {
            while (i < n && (source[i] === ' ' || source[i] === '\t')) i++
            if (source[i] !== '\n' && source[i] !== '\r') throw new Error(`${file}: TOML 非法行尾续行转义`)
          }
          while (i < n && (source[i] === ' ' || source[i] === '\t' || source[i] === '\r' || source[i] === '\n')) i++
          continue
        }
        throw new Error(`${file}: TOML 非法转义序列 \\${esc}`)
      }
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

  function readKeyPath() {
    const parts = [readKeyPart()]
    while (true) {
      skipSpaces()
      if (source[i] === '.') { i++; parts.push(readKeyPart()) }
      else break
    }
    return parts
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
      i++
      const entries = []
      while (i < n) {
        skipSpaces()
        if (source[i] === '}') { i++; return { __inlineTable: true, entries } }
        const subParts = readKeyPath()
        skipSpaces()
        if (source[i] !== '=') throw new Error(`${file}: TOML 内联表缺少 =`)
        i++
        const subVal = readValue()
        entries.push([subParts, subVal])
        skipSpaces()
        if (source[i] === ',') { i++; continue }
        if (source[i] === '}') { i++; return { __inlineTable: true, entries } }
        throw new Error(`${file}: TOML 内联表分隔无效`)
      }
      throw new Error(`${file}: TOML 内联表未闭合`)
    }
    const start = i
    while (i < n && source[i] !== '\n' && source[i] !== '\r' && source[i] !== '#' && source[i] !== ',' && source[i] !== ']' && source[i] !== '}') i++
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
      const parts = readKeyPath()
      skipSpaces()
      if (arrayTable ? source.slice(i, i + 2) !== ']]' : source[i] !== ']') throw new Error(`${file}: TOML 表头未闭合`)
      i += arrayTable ? 2 : 1
      const tk = tableKey(parts)
      if (!arrayTable) {
        if (definedHeaders.has(tk)) throw new Error(`${file}: 重复定义 TOML 表头 ${tk}`)
        definedHeaders.add(tk)
      }
      sectionParts = parts
      skipLineRest()
      continue
    }
    const keyParts = readKeyPath()
    skipSpaces()
    if (source[i] !== '=') { skipLineRest(); continue }
    i++
    const val = readValue()
    setEntry([...sectionParts, ...keyParts.slice(0, -1)], keyParts[keyParts.length - 1], val)
    skipSpaces()
    if (source[i] === '#') skipLineRest()
    else if (source[i] === '\r' || source[i] === '\n') i++
  }
  return tables
}

function parseTomlNumber(raw) {
  if (typeof raw !== 'string') return undefined
  if (!/^\d(?:_?\d)*(?:\.\d(?:_?\d)*)?$/.test(raw)) return undefined
  const num = Number(raw.replaceAll('_', ''))
  return Number.isFinite(num) ? num : undefined
}

function readWebCoverage(source, baseline) {
  const tree = parseTs(source, WEB)
  const root = extractVitestRootObject(tree, baseline)
  if (!root) return {}
  let testNode
  for (const prop of root.properties) {
    if (ts.isSpreadAssignment(prop)) throw new Error(`${WEB} 顶层配置禁止使用展开覆盖 (${prop.getText(tree)})`)
    if (!ts.isPropertyAssignment(prop)) {
      if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === 'test') {
        throw new Error(`${WEB}: test 必须是显式对象字面量属性`)
      }
      continue
    }
    // 仅对顶层属性检查是否与 test 冲突，避免误拒 resolve.alias 中的合法计算键名
    const key = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : null
    if (ts.isComputedPropertyName(prop.name)) {
      throw new Error(`${WEB} 顶层配置禁止使用计算属性名 (${prop.getText(tree)})`)
    }
    if (key === 'plugins' && !baseline) {
      throw new Error(`${WEB}: 禁止在 vitest.config.ts 中定义 plugins（防止运行时钩子篡改覆盖率配置）`)
    }
    if (key === 'test') {
      if (testNode) throw new Error(`${WEB}: 顶层重复属性 test`)
      testNode = prop.initializer
    }
  }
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
  if (!baseline) {
    const enabled = unwrapExpr(coverageProps.get('enabled'))
    if (enabled && enabled.kind === ts.SyntaxKind.FalseKeyword) throw new Error(`${WEB}: coverage.enabled 不可关闭`)
    const all = unwrapExpr(coverageProps.get('all'))
    if (all && all.kind === ts.SyntaxKind.FalseKeyword) throw new Error(`${WEB}: coverage.all 不可关闭`)
  }
  const thresholdsNode = coverageProps.get('thresholds')
  const web = numericTable(thresholdsNode, `${WEB} coverage.thresholds`, { allowMissing: baseline }, tree)
  if (thresholdsNode && (Object.keys(web).length !== COVERAGE_METRICS.length ||
    COVERAGE_METRICS.some((metric) => !Object.hasOwn(web, metric) || web[metric] > 100))) {
    throw new Error(`${WEB}: coverage.thresholds 必须包含四项全局覆盖率百分比`)
  }
  if (!baseline) {
    const include = stringArray(coverageProps.get('include'), `${WEB} coverage.include`)
    if (!include.includes(REQUIRED_WEB_INCLUDE)) {
      throw new Error(`${WEB}: coverage.include 必须包含 ${REQUIRED_WEB_INCLUDE}`)
    }
    const negInclude = include.filter((pat) => pat.startsWith('!'))
    if (negInclude.length) {
      throw new Error(`${WEB}: coverage.include 禁止否定排除模式 (${negInclude.join(', ')})`)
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
  const report = tables.get(tableKey(['tool', 'coverage', 'report']))
  const run = tables.get(tableKey(['tool', 'coverage', 'run']))
  const num = parseTomlNumber(report?.get('fail_under'))
  if ((!baseline && num === undefined) || (num !== undefined && num > 100)) {
    throw new Error(`${CLI}: [tool.coverage.report] 必须定义有效的 fail_under`)
  }
  if (!baseline) {
    const sources = run?.get('source')
    if (!Array.isArray(sources) || !sources.includes('src/cli')) {
      throw new Error(`${CLI}: [tool.coverage.run] source 必须包含 src/cli`)
    }
    for (const [sectionName, bucket] of [['tool.coverage.run', run], ['tool.coverage.report', report]]) {
      for (const forbidden of FORBIDDEN_CLI_FILTER_KEYS) {
        if (bucket?.has(forbidden)) {
          throw new Error(`${CLI}: [${sectionName}] 禁止配置 ${forbidden} 缩小覆盖率统计范围`)
        }
      }
    }
    const pytestOpts = tables.get(tableKey(['tool', 'pytest', 'ini_options']))?.get('addopts')
    const addoptsText = Array.isArray(pytestOpts) ? pytestOpts.join(' ') : (typeof pytestOpts === 'string' ? pytestOpts : '')
    if (/(?:^|\s)--(?:no-cov|cov-fail-under)(?:=|\s|$)/.test(addoptsText)) {
      throw new Error(`${CLI}: [tool.pytest.ini_options] addopts 禁止包含 --no-cov 或 --cov-fail-under`)
    }
  }
  return num === undefined ? {} : { fail_under: num }
}

function readExemptions(source, file, baseline, present, checkLimit = false) {
  if (baseline && !present) return { table: {}, limit: undefined }
  const tree = parseTs(source, file)
  assertNoMutation(tree, file, new Set(checkLimit ? ['EXEMPT', 'LIMIT'] : ['EXEMPT']))
  const exemptNode = findUniqueVar(tree, file, 'EXEMPT')
  const table = numericTable(exemptNode, `${file} EXEMPT`, { requireFrozen: !baseline }, tree)
  let limit
  if (checkLimit) {
    const limitNode = findUniqueVar(tree, file, 'LIMIT')
    if (limitNode) {
      limit = parseTsNumber(limitNode, `${file} LIMIT`)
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

export function resolveBaselineRef(git, env = process.env) {
  const event = env.GITHUB_EVENT_NAME ?? ''
  const beforeSha = env.GITHUB_EVENT_BEFORE ?? ''
  const isMasterPush = event === 'push' && env.GITHUB_REF === 'refs/heads/master'
  if (isMasterPush) {
    if (beforeSha === ZERO_SHA) return null
    if (!/^[0-9a-f]{40}$/i.test(beforeSha)) {
      throw new Error(`master 推送事件缺少有效的 GITHUB_EVENT_BEFORE (${beforeSha || '空'})，拒绝跳过棘轮检查`)
    }
    const exists = () => {
      try {
        git('cat-file', '-e', `${beforeSha}^{commit}`)
        return true
      } catch {
        return false
      }
    }
    if (!exists()) {
      try {
        git('fetch', '--no-tags', '--depth=1', 'origin', beforeSha)
      } catch {
        // 下方复查并报错
      }
    }
    if (!exists()) throw new Error(`无法读取 master 推送前提交 ${beforeSha}，拒绝跳过棘轮检查`)
    return beforeSha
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

/** 加载 Vitest 合并完所有 Vite/Vitest 插件后的最终生效覆盖率配置，防插件 config() 钩子绕过。 */
export async function verifyResolvedWebCoverage(cwd, expectedWeb, configPath = resolve(cwd, WEB)) {
  const { resolveConfig } = await import('vitest/node')
  const { vitestConfig } = await resolveConfig({ root: cwd, config: configPath, coverage: { enabled: true } })
  const cov = vitestConfig?.coverage
  if (!cov || typeof cov !== 'object') throw new Error(`${WEB}: Vitest 最终生效配置缺少 coverage`)
  if (cov.enabled === false) throw new Error(`${WEB}: Vitest 最终生效配置关闭了 coverage.enabled`)
  if (cov.all === false) throw new Error(`${WEB}: Vitest 最终生效配置关闭了 coverage.all`)
  if (cov.provider !== 'v8') throw new Error(`${WEB}: Vitest 最终生效 coverage.provider 必须为 v8 (${cov.provider})`)
  const include = Array.isArray(cov.include) ? cov.include : []
  if (!include.includes(REQUIRED_WEB_INCLUDE)) {
    throw new Error(`${WEB}: Vitest 最终生效 coverage.include 缺少 ${REQUIRED_WEB_INCLUDE}`)
  }
  const negInclude = include.filter((pat) => typeof pat === 'string' && pat.startsWith('!'))
  if (negInclude.length) {
    throw new Error(`${WEB}: Vitest 最终生效 coverage.include 包含否定模式 (${negInclude.join(', ')})`)
  }
  const exclude = Array.isArray(cov.exclude) ? cov.exclude : []
  const extraExcludes = exclude.filter((pat) => !ALLOWED_WEB_EXCLUDES.has(pat) && !isVitestConfigExclude(pat))
  if (extraExcludes.length) {
    throw new Error(`${WEB}: Vitest 最终生效 coverage.exclude 包含未授权排除 (${extraExcludes.join(', ')})`)
  }
  const thresholds = cov.thresholds ?? {}
  for (const metric of COVERAGE_METRICS) {
    const actual = thresholds[metric]
    const expected = expectedWeb[metric]
    if (typeof actual !== 'number' || !Number.isFinite(actual)) {
      throw new Error(`${WEB}: Vitest 最终生效 thresholds.${metric} 缺失或无效`)
    }
    if (expected !== undefined && actual < expected) {
      throw new Error(`${WEB}: Vitest 最终生效 thresholds.${metric} 被运行时改低 (${expected} → ${actual})`)
    }
  }
}

async function main() {
  const cwd = fileURLToPath(new URL('..', import.meta.url))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()
  const current = Object.fromEntries(FILES.map((file) => [file, readFileSync(resolve(cwd, file), 'utf8')]))
  const currentSettings = readSettings(current, false)
  const baseRef = resolveBaselineRef(git)
  if (!baseRef) {
    await verifyResolvedWebCoverage(cwd, currentSettings.web)
    console.log('当前即为棘轮基准（或首次建分支），已检查静态配置、Vitest 生效配置与只读守卫')
    return
  }
  const tracked = new Set(git('ls-tree', '--name-only', '-r', baseRef, '--', ...FILES).split(/\r?\n/))
  const base = Object.fromEntries(FILES.filter((file) => tracked.has(file)).map((file) => [file, git('show', `${baseRef}:${file}`)]))
  const errors = compareRatchets(base, current)
  if (errors.length) throw new Error(errors.join('\n'))
  await verifyResolvedWebCoverage(cwd, currentSettings.web)
  console.log(`棘轮检查通过（基准 ${baseRef}，已核验 Vitest 生效配置）`)
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
