// node tests/tour/pdfTextLayer/run.mjs [--edge]（Windows ARM 可使用本机 Edge）
// 在内存中构建并从 Playwright 路由提供资源，无共享 dist、报告目录、监听端口或外网。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import react from '@vitejs/plugin-react-swc'
import tailwindcss from '@tailwindcss/vite'
import yaml from '@rollup/plugin-yaml'
import { chromium, expect } from '@playwright/test'
import { makePdf } from '../../fixtures/source-reader/make-pdf.mjs'
import { parsePagesHeaders, pagesHeadersFor } from '../pagesHeaders.mjs'

const root = fileURLToPath(new URL('.', import.meta.url))
const rules = parsePagesHeaders(readFileSync(resolve(root, '../../../public/_headers'), 'utf8'))
const bundle = await build({
  root, configFile: false, envFile: false, publicDir: false, plugins: [react(), tailwindcss(), yaml()],
  resolve: { alias: { '@': resolve(root, '../../../src') } },
  build: { write: false, reportCompressedSize: false, chunkSizeWarningLimit: 2000 },
})
const assets = new Map(bundle.output.map(item => ['/' + item.fileName, item.type === 'chunk' ? item.code : item.source]))
assets.set('/fixture.pdf', Buffer.from(makePdf(100)))
const origin = 'http://localhost:5199'
const channel = process.argv.includes('--edge') ? 'msedge' : undefined
const browser = await chromium.launch({ channel, args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'] })
console.log(channel ?? 'chromium', browser.version())
const limit = setTimeout(() => {
  console.error('PDF 浏览器验收超过 150 秒')
  process.exitCode = 1
  void browser.close()
}, 150000)
try {
  const context = await browser.newContext({
    locale: 'zh-CN', viewport: { width: 600, height: 900 }, serviceWorkers: 'block',
    permissions: ['clipboard-read', 'clipboard-write'],
  })
  const errors = []
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    const path = url.pathname === '/' ? '/index.html' : url.pathname
    if (url.origin !== origin || !assets.has(path)) {
      errors.push('unexpected request ' + path)
      return route.abort()
    }
    const type = path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css'
      : path.endsWith('.pdf') ? 'application/pdf' : 'text/javascript'
    return route.fulfill({ headers: pagesHeadersFor(rules, path), contentType: type, body: assets.get(path) })
  })
  const page = await context.newPage()
  page.on('pageerror', error => { errors.push(error.message); console.error(error) })
  page.on('console', msg => {
    if (msg.type() === 'error') { errors.push(msg.text()); console.error(msg.text()) }
  })
  page.setDefaultTimeout(25000)
  const response = await page.goto(origin)
  assert.match(response.headers()['content-security-policy'], /script-src 'self'/)
  const click = name => {
    console.log('点击', name)
    return page.getByRole('button', { name, exact: true }).click()
  }
  const layer = page.locator('[data-pdf-text-layer]')
  const stats = () => page.evaluate(() => {
    const { live, ...data } = window.metrics
    return { ...data, live: live() }
  })
  await click('直达九十')
  await expect(layer).toContainText('Fixture page 90')
  await expect.poll(async () => (await stats()).live).toBe(3)
  const first = await stats()
  assert.deepEqual(first.first, [90])
  assert.deepEqual(first.renders.slice().sort(), [89, 90, 91])
  await click('搜索第十页')
  await expect(layer).toContainText('Fixture page 10')
  await expect(layer.locator('.pdf-text-hit')).toHaveText('10')
  await expect.poll(async () => (await stats()).live).toBe(3)
  await click('收起')
  await expect.poll(async () => (await stats()).live).toBe(0)
  const closed = await stats()
  assert.deepEqual(closed.requests, [90, 89, 91, 10, 9, 11])
  await page.evaluate(() => new Promise(resolve => requestIdleCallback(() => resolve(true), { timeout: 500 })))
  assert.deepEqual(await stats(), closed)
  console.log('90 → 10 → 关闭', closed)

  await click('大页')
  await page.waitForFunction(() => window.metrics.selectable >= 0)
  // 与 pdfFixture.test.ts 一致，pdf.js 在相邻单词之间补的纯空白项不计为词。
  const counts = await layer.locator('span').evaluateAll(spans => ({
    words: spans.filter(el => el.textContent.trim()).length, nodes: spans.length,
  }))
  assert.equal(counts.words, 5000)
  assert.ok(await layer.evaluate(el => el.textContent.startsWith('w0000 w0001 w0002')))
  const { selectable } = await stats()
  console.log('5000 项可选字 ms', selectable, counts)
  await click('收起')
  await click('首页')
  await expect(layer).toContainText('quick brown fox')
  const checkLayout = async () => {
    const error = await layer.evaluate(el => {
      const text = el.getBoundingClientRect()
      const canvas = document.querySelector('#panel canvas').getBoundingClientRect()
      return Math.max(...['top', 'bottom', 'left', 'right'].map(edge => Math.abs(canvas[edge] - text[edge])))
    })
    console.log('对齐偏差 px', page.viewportSize().width, error)
    assert.ok(error <= 1)
    assert.equal(await page.locator('#panel, #panel [data-slot="scroll-area-viewport"]').evaluateAll(
      els => els.every(el => el.scrollWidth === el.clientWidth)), true)
    const points = await layer.locator('span').first().evaluate(span => {
      const range = document.createRange()
      range.setStart(span.firstChild, 4)
      range.setEnd(span.firstChild, 19)
      const r = range.getBoundingClientRect()
      return { left: r.left, right: r.right, y: r.top + r.height / 2, color: getComputedStyle(span).color }
    })
    assert.equal(points.color, 'rgba(0, 0, 0, 0)')
    await page.mouse.move(points.left, points.y)
    await page.mouse.down()
    await page.mouse.move(points.right, points.y, { steps: 12 })
    await page.mouse.up()
    assert.equal(await page.evaluate(() => getSelection().toString().trim()), 'quick brown fox')
    await page.keyboard.press('Control+c')
    assert.equal((await page.evaluate(() => navigator.clipboard.readText())).trim(), 'quick brown fox')
  }
  await checkLayout()
  await click('明暗')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await checkLayout()
  await click('跨行')
  await expect(layer.locator('.pdf-text-hit')).toHaveText(['runs across', 'two separate'])
  await click('落空')
  await expect(page.getByText('只定位到页')).toBeVisible()
  await expect(layer.locator('.pdf-text-hit')).toHaveCount(0)
  await click('下一页')
  const label = page.getByText('本页没有文字层，无法选字')
  await expect(label).toBeVisible()
  assert.equal(await layer.count(), 0)
  assert.ok((await label.boundingBox()).y >= await page.locator('#panel canvas').evaluate(c => c.getBoundingClientRect().bottom))
  await click('版本')
  const dialog = page.getByTestId('extraction-version-dialog')
  await expect(dialog).toBeVisible()
  assert.ok(await dialog.evaluate(el => el.scrollWidth === el.clientWidth && el.classList.contains('grid-cols-1') &&
    [...el.querySelectorAll('*')].every(child => child.getBoundingClientRect().right <= innerWidth)))
  await click('取消')
  await expect(dialog).toHaveCount(0)
  await page.evaluate(() => {
    const next = document.querySelector('button[aria-label="下一页"]')
    for (let n = 3; n <= 50; n++) next.click()
  })
  await expect(layer).toContainText('Fixture page 50')
  await click('收起')
  const final = await stats()
  assert.ok(final.peak <= 3 && final.peakLayers === 1 && final.live === 0)
  assert.deepEqual(errors, [])
  assert.ok(selectable <= 500, '5000 项应在 500ms 内可选字，实际 ' + selectable + 'ms')
  console.log('PDF tour PASS', { peak: final.peak, layers: final.peakLayers, live: final.live })
} finally {
  clearTimeout(limit)
  await browser.close()
}
