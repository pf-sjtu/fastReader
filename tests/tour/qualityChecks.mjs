/** node tests/tour/qualityChecks.mjs · 单浏览器，内存构建独立组件，所有 URL 均由拦截器处理。 */
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { build } from 'vite'
import react from '@vitejs/plugin-react-swc'
import tailwindcss from '@tailwindcss/vite'
import { chromium, expect } from '@playwright/test'

const bundle = await build({
  configFile: false, publicDir: false, plugins: [react(), tailwindcss({ optimize: false })],
  resolve: { alias: { '@': resolve('src') } },
  build: {
    write: false, minify: false,
    rollupOptions: { input: resolve('tests/fixtures/quality-checks/panel.tsx'), output: { inlineDynamicImports: true } },
  },
})
const js = bundle.output.find(file => file.type === 'chunk').code
const css = bundle.output.find(file => file.fileName.endsWith('.css')).source
const html = '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/panel.css"><div id="root"></div><script type="module" src="/panel.js"></script>'
const browser = await chromium.launch({ args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND'] })
try {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const page = await browser.newPage({ viewport, serviceWorkers: 'block' })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => {
      switch (route.request().url()) {
        case 'http://localhost/': return route.fulfill({ contentType: 'text/html', body: html })
        case 'http://localhost/panel.js': return route.fulfill({ contentType: 'text/javascript', body: js })
        case 'http://localhost/panel.css': return route.fulfill({ contentType: 'text/css', body: css })
        default: errors.push(route.request().resourceType()); return route.abort()
      }
    })
    await page.goto('http://localhost/')
    const dialog = page.getByRole('dialog')
    const button = name => dialog.getByRole('button', { name, exact: true }).first()
    const activate = async name => {
      await button(name).focus()
      await page.keyboard.press('Enter')
    }
    await expect(button('待复核 20')).toBeVisible()
    const bounds = await dialog.evaluate(el => ({
      overflow: el.scrollWidth - el.clientWidth,
      outside: [...el.querySelectorAll('*')].filter(node => node.getBoundingClientRect().right > innerWidth + 1).length,
      vertical: el.getBoundingClientRect().bottom > innerHeight,
    }))
    assert.deepEqual(bounds, { overflow: 0, outside: 0, vertical: false })
    await activate('忽略此条')
    await expect(button('待复核 19')).toBeFocused()
    await page.keyboard.press('Tab')
    // 每章未带旁路，且两段各含一个无法核对的数字。
    await expect(button('无法检查 60')).toBeFocused()
    await activate('已忽略 1')
    await activate('恢复提示')
    await expect(button('已忽略 0')).toBeFocused()
    await activate('待复核 20')
    await activate('查看更多')
    await expect(dialog.getByRole('article')).toHaveCount(20)
    await activate('重做本章（可能收费）')
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('output')).toHaveText('确认 cloud-0')
    await page.getByText('打开', { exact: true }).click()
    await expect(button('待复核 20')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    assert.deepEqual(errors, [])
    console.info(viewport, bounds, '键盘忽略、恢复、展开、手动重做入口、Esc 通过，无额外请求')
    await page.close()
  }
} finally {
  await browser.close()
}
