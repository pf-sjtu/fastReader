// 与 pdfTextLayer 一样，只在内存提供 Vite 生产构建。串行单页，无服务端和外网。
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { cpus, arch, release } from 'node:os'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import react from '@vitejs/plugin-react-swc'
import tailwindcss from '@tailwindcss/vite'
import yaml from '@rollup/plugin-yaml'
import { chromium } from '@playwright/test'
import { parsePagesHeaders, pagesHeadersFor } from '../pagesHeaders.mjs'
import { samples } from './samples.mjs'

const root = fileURLToPath(new URL('.', import.meta.url))
const paired = process.argv.includes('--paired')
const reference = (paired || process.argv.includes('--reference-ui')) && '535ad8cf9475521fcb4adc01ea30dac12d670882'
const source = path => execFileSync('git', ['show', reference + ':' + path], { encoding: 'utf8' })
const selection = 'src/components/sections/ChapterSelectionSection.tsx'
const referenceFiles = new Set()
function original(path) {
  referenceFiles.add(path)
  return source(path)
}
const referenceUI = reference && {
  name: 'reference-selection',
  enforce: 'pre',
  load(id) {
    const path = id.replaceAll('\\', '/')
    if (path.endsWith('/' + selection)) return original(selection)
    // 同一构建同一选章控件，只有旧路径加载基准版本的预检代码。
    if (path.endsWith('/preflight/report.ts?baseline'))
      return original('src/services/preflight/report.ts').replace("'./rules'", "'./rules.ts?baseline'")
    if (path.endsWith('/preflight/rules.ts?baseline')) return original('src/services/preflight/rules.ts')
  },
}
const rules = parsePagesHeaders(readFileSync(resolve(root, '../../../public/_headers'), 'utf8'))
const bundle = await build({
  root, configFile: false, envFile: false, publicDir: false, plugins: [referenceUI, react(), tailwindcss(), yaml()],
  resolve: { alias: { '@': resolve(root, '../../../src') } },
  build: { write: false, reportCompressedSize: false, chunkSizeWarningLimit: 3500 },
  logLevel: 'warn',
})
if (paired) assert.equal(referenceFiles.size, 3, '未加载指定版本的选章和预检模块')
const assets = await samples()
const inputs = Object.fromEntries([...assets].map(([key, data]) =>
  [key, { bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') }]))
for (const item of bundle.output) assets.set('/' + item.fileName, item.type === 'chunk' ? item.code : item.source)
const origin = 'http://localhost:5199'
const browser = await chromium.launch({ channel: process.argv.includes('--edge') ? 'msedge' : undefined,
  args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'] })
const smoke = process.argv.includes('--smoke')
const kinds = ['md', 'epub', 'pdf', 'library', 'charts']
const filter = process.argv.filter(s => kinds.includes(s))
const runs = []
const report = { utc: new Date().toISOString(), reference, inputs, cpu: cpus()[0].model, arch: arch(), os: release(), browser: browser.version(), runs }
const timeout = setTimeout(() => void browser.close(), 600000)
const errors = []

async function open(viewport) {
  const context = await browser.newContext({ locale: 'zh-CN', viewport, serviceWorkers: 'block', reducedMotion: 'reduce' })
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    const path = url.pathname === '/' ? '/index.html' : url.pathname
    if (url.origin !== origin || !assets.has(path)) {
      errors.push('unexpected request ' + path)
      return route.abort()
    }
    const type = path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css'
      : path.startsWith('/book.') ? 'application/octet-stream' : 'text/javascript'
    return route.fulfill({ headers: pagesHeadersFor(rules, path), contentType: type, body: assets.get(path) })
  })
  const page = await context.newPage()
  page.on('pageerror', error => { errors.push(error.message); console.error(error) })
  page.on('console', msg => {
    if (msg.type() === 'error') { errors.push(msg.text()); console.error(msg.text()) }
  })
  await page.goto(origin + '/#/library')
  await page.waitForFunction(() => window.benchmark)
  return page
}

async function measure(viewport, kind, round, variant) {
  const page = await open(viewport)
  let workers = 0
  page.on('worker', () => workers++)
  try {
    for (const cache of ['cold', 'warm']) {
      const result = await page.evaluate(([k, old]) => window.benchmark(k, old), [kind, variant === 'before'])
      await page.locator(result.selector).first().press(result.key)
      const more = await page.evaluate(() => window.finish())
      const record = { ...viewport, kind, cache, round, variant, ...result.metrics, ...more }
      runs.push(record)
      console.log(JSON.stringify(record))
      assert.deepEqual(errors, [])
    }
    if (kind === 'md') assert.equal(workers, variant === 'before' ? 0 : 2)
  } finally { await page.context().close() }
}

try {
  console.log(report)
  for (const width of [1366, 390]) {
    const viewport = { width, height: width === 390 ? 844 : 768 }
    for (const kind of filter.length ? filter : kinds) {
      for (let round = 1; round <= (smoke ? 1 : 5); round++) {
        const order = round % 2 ? ['before', 'after'] : ['after', 'before']
        for (const variant of paired ? order : ['after']) await measure(viewport, kind, round, variant)
      }
    }
  }
  if (!filter.length || filter.includes('md')) {
    const page = await open({ width: 1366, height: 768 })
    let workers = 0
    page.on('worker', () => workers++)
    report.parity = await page.evaluate(() => window.verify())
    assert.ok(workers > 0)
    assert.deepEqual(errors, [])
    console.log(report.parity)
    await page.context().close()
  }
  if (!smoke && process.argv.includes('--save')) {
    const output = resolve(root, (paired ? 'paired-' : '') + (filter.length ? filter.join('-') : 'current') + '.json')
    const { runs: rows, ...header } = report
    const format = value => JSON.stringify(value, (_, val) => typeof val === 'number' ? +val.toFixed(1) : val)
    writeFileSync(output, format(header).slice(0, -1) + ',"runs":[\n' + rows.map(format).join(',\n') + '\n]}\n')
    console.log(output)
  }
} finally {
  clearTimeout(timeout)
  await browser.close()
}
