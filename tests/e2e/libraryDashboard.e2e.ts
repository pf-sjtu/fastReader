import { expect, test } from '@playwright/test'
import { resolve } from 'node:path'
import { build } from 'vite'
import react from '@vitejs/plugin-react-swc'
import tailwind from '@tailwindcss/vite'
import yaml from '@rollup/plugin-yaml'

test('书库 · 键盘选择同名文件，切书单排除隐藏项后才入队', async ({ page }) => {
  test.setTimeout(180_000)
  // 仅在内存打包独立书库夹具，避免读取实际 WebDAV、启动应用或覆盖 dist。
  const result = await build({
    configFile: false, envFile: false, publicDir: false, logLevel: 'error',
    plugins: [react(), tailwind({ optimize: false }), yaml()], resolve: { alias: { '@': resolve('src') } },
    build: { write: false, target: 'esnext', minify: false, cssCodeSplit: false,
      rollupOptions: { input: resolve('tests/e2e/fixtures/libraryDashboard.tsx') } },
  })
  if (!('output' in result)) throw new Error('未生成书库夹具')
  const files = result.output
  const entry = files.find(f => f.type === 'chunk' && f.isEntry)!
  const css = files.find(f => f.fileName.endsWith('.css'))!
  const origin = 'http://127.0.0.1'
  const unexpected: string[] = []
  let confirmed = false
  page.on('pageerror', err => unexpected.push(err.message))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (confirmed && url.origin === origin && url.pathname === '/api/state/batch') {
      return route.fulfill({ json: { version: 1 } })
    }
    if (url.origin === origin && url.pathname === '/') return route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/' +
        css.fileName + '"><div id="root"></div><script type="module" src="/' + entry.fileName + '"></script>' })
    const file = files.find(f => url.origin === origin && '/' + f.fileName === url.pathname)
    if (!file) {
      unexpected.push(url.pathname)
      return route.abort()
    }
    return route.fulfill(file.type === 'chunk' ? { contentType: 'text/javascript', body: file.code }
      : { contentType: 'text/css', body: Buffer.from(file.source) })
  })
  await page.goto(origin)
  expect(unexpected).toEqual([])
  const key = async (name: string) => page.getByRole('button', { name, exact: true }).press('Enter')
  await page.getByRole('checkbox', { name: '选择 /s/同名.epub' }).press('Space', { timeout: 45000 })
  await page.getByRole('checkbox', { name: '选择 /s/同名.pdf' }).press('Space')
  await page.getByRole('button', { name: /周末书单/ }).press('Enter')
  await expect(page.getByText('已选 2 本 · 隐藏 1 本')).toBeVisible()
  await key('预估')
  await expect(page.getByTestId('queue')).toHaveText('0')
  await expect(page.getByLabel('核对目标').getByRole('listitem')).toHaveCount(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await key('排除隐藏项')
  await key('处理（1）')
  await expect(page.getByLabel('核对目标').getByRole('listitem')).toHaveCount(1)
  confirmed = true
  await key('确认入队')
  await expect(page.getByTestId('queue')).toHaveText('1')
  expect(unexpected).toEqual([])
})
