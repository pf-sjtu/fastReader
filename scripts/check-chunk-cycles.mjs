// 检查生产构建的静态依赖环与登录首屏加载边界。
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'

const dir = process.argv[2] ?? 'dist/assets'
const files = readdirSync(dir).filter((f) => f.endsWith('.js'))
const sources = new Map(files.map((f) => [f, readFileSync(join(dir, f), 'utf8')]))
const graph = new Map(
  [...sources].map(([f, src]) => {
    // 仅静态 import/export-from（动态 import(...) 不参与初始化顺序）
    const deps = [...src.matchAll(/(?:\bimport\s*|\b(?:import|export)\s*[^;"'()]*?\bfrom\s*)(["'])\.\/([^"']+\.js)\1/g)].map((m) => m[2])
    return [f, [...new Set(deps)].filter((d) => sources.has(d))]
  })
)

const state = new Map()
const stack = []
const cycles = []
function visit(n) {
  state.set(n, 1)
  stack.push(n)
  for (const d of graph.get(n) ?? []) {
    if (state.get(d) === 1) cycles.push([...stack.slice(stack.indexOf(d)), d])
    else if (!state.has(d)) visit(d)
  }
  stack.pop()
  state.set(n, 2)
}
for (const f of files) if (!state.has(f)) visit(f)

if (cycles.length) {
  console.error('❌ 发现 chunk 循环依赖：')
  for (const c of cycles) console.error('  ' + c.join(' → '))
  process.exit(1)
}
console.log(`✅ ${files.length} 个 chunk 无静态循环依赖`)

function staticClosure(roots) {
  const reachable = new Set()
  function walk(chunk) {
    if (!sources.has(chunk)) throw new Error(`构建产物缺少 chunk：${chunk}`)
    if (reachable.has(chunk)) return
    reachable.add(chunk)
    for (const dep of graph.get(chunk)) walk(dep)
  }
  for (const chunk of roots) walk(chunk)
  return reachable
}

const html = readFileSync(join(dirname(dir), 'index.html'), 'utf8')
const initial = [...html.matchAll(/<(?:script\b[^>]*\bsrc|link\b[^>]*\brel="modulepreload"[^>]*\bhref)="[^"]*\/([^"/]+\.js)"/g)]
  .map((match) => match[1])
if (!initial.length) throw new Error('找不到生产构建的登录入口脚本')

const login = staticClosure(initial)
const lazyChunk = (name) => {
  const file = files.find((f) => f.startsWith(`${name}-`))
  if (!file) throw new Error(`构建产物缺少独立加载的 ${name} chunk`)
  return file
}
const app = lazyChunk('App')
const startup = lazyChunk('startup')
const [wizard, library, processConfig, reader] = ['InitWizard', 'LibraryView', 'ProcessConfig', 'ReaderWorkspace'].map(lazyChunk)
const stageChunks = [wizard, library, processConfig, reader]
const earlyLogin = [startup, app, ...stageChunks].filter((f) => login.has(f))
const appClosure = staticClosure([app])
const earlyApp = stageChunks.filter((f) => appClosure.has(f))
const libraryClosure = staticClosure([library])
const earlyLibrary = [processConfig, reader].filter((f) => libraryClosure.has(f))
if (earlyLogin.length || earlyApp.length || earlyLibrary.length) {
  throw new Error(`登录、主应用或书库入口提前加载模块：${[...earlyLogin, ...earlyApp, ...earlyLibrary].join(', ')}`)
}

const sizes = [...login].map((f) => Buffer.from(sources.get(f), 'utf8'))
const raw = sizes.reduce((sum, bytes) => sum + bytes.length, 0)
const gzip = sizes.reduce((sum, bytes) => sum + gzipSync(bytes).length, 0)
const kib = (size) => `${(size / 1024).toFixed(1)} KiB`
const maxLoginGzip = 200 * 1024
if (gzip > maxLoginGzip) throw new Error(`登录首屏 JS 超出 ${kib(maxLoginGzip)} gzip 预算（${kib(gzip)}）`)
console.log(`✅ 登录首屏 JS ${login.size} 个 chunk，${kib(raw)} 原始 / ${kib(gzip)} gzip`)
