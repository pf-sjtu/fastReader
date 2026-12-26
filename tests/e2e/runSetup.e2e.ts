import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, test as base, type Locator, type Page } from '@playwright/test'
import { installAiStub } from './aiStub'
import { makeEpub } from './fixtures/makeEpub'
import { startSmokeServer, TEST_PASSWORD } from './server'

const test = base.extend<{ origin: string }>({
  origin: async ({ context }, provide) => {
    const server = await startSmokeServer({ processing: { processingMode: 'summary' } })
    const stub = await installAiStub(context)
    try {
      await provide(server.origin)
    } finally {
      await context.close()
      await server.close()
      expect(stub.external).toEqual([])
      expect(stub.unexpected).toEqual([])
      expect(Object.values(stub.calls).every(n => n === 0), '选章、预估与取消确认均不得请求模型').toBe(true)
    }
  },
})

async function login(page: Page, origin: string) {
  await page.goto(origin)
  await page.getByPlaceholder('请输入共享密码').fill(TEST_PASSWORD)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.locator('input#file')).toBeAttached()
}

async function checkWidth(area: Locator) {
  await expect(area).toBeVisible()
  await expect.poll(() => area.evaluate(el => {
    const bounds = el.getBoundingClientRect()
    return el.scrollWidth <= el.clientWidth && bounds.left >= -0.5 && bounds.right <= innerWidth + 0.5 &&
      !Array.from(el.querySelectorAll('*')).some(child => child.getBoundingClientRect().right > innerWidth + 0.5)
  })).toBe(true)
}

async function checkBar(page: Page, count: number) {
  const bar = page.getByTestId('run-decision-bar')
  const start = bar.getByRole('button', { name: '开始处理', exact: true })
  const estimate = bar.getByTestId('run-estimate-brief')
  await expect(bar).toContainText('已选 ' + count + '/60')
  await expect(start).toBeEnabled()
  await expect(estimate).toContainText('tokens')
  for (const item of [bar, start, estimate]) await expect(item).toBeInViewport({ ratio: 1 })
  const topElement = await start.evaluate(el => {
    const rect = el.getBoundingClientRect()
    const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
    return el.contains(top) ? 'start' : top?.closest('[data-sonner-toast]') ? 'toast' : top?.tagName
  })
  expect(topElement).toBe('start')
  expect(await bar.evaluate(el => el.getBoundingClientRect().height <= 4 * parseFloat(getComputedStyle(document.documentElement).fontSize) + 1)).toBe(true)
  await checkWidth(bar)
  expect(await page.locator('.scroll-container').first().evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  return estimate.innerText()
}

test('60 章首屏、按字数筛选与滚动到底始终能看到预估并操作主按钮', async ({ page, origin }) => {
  await login(page, origin)
  const md = Array.from({ length: 60 }, (_, i) =>
    '# 第' + (i + 1) + '章 潮位观察\n' + '潮'.repeat(i < 3 ? 100 : i < 15 ? 400 : 1100)).join('\n')
  await page.locator('input#file').setInputFiles({ name: '长篇观测.md', mimeType: 'text/markdown', buffer: Buffer.from(md) })
  const initial = await checkBar(page, 60)
  await page.getByRole('button', { name: '更换', exact: true }).click()
  await expect(page.locator('input#file')).toBeAttached()
  await page.getByRole('button', { name: '收起', exact: true }).click()
  await checkWidth(page.getByTestId('preflight-summary'))
  const list = page.locator('#chapter-list')
  await checkWidth(list)
  expect(await list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
  const issues = page.getByRole('button', { name: '只看有问题的章' })
  await issues.click()
  await expect(list.getByRole('checkbox')).toHaveCount(3)
  await checkWidth(list)
  expect(await checkBar(page, 60)).toBe(initial)
  await issues.click()
  await page.locator('#char-filter').click()
  await page.getByRole('slider').press('End')
  expect(await checkBar(page, 45)).not.toBe(initial)
  await page.getByRole('button', { name: '只看已选' }).click()
  await expect(list.getByRole('checkbox')).toHaveCount(45)
  await page.getByRole('button', { name: '展开全部', exact: true }).click()
  expect(await list.evaluate(el => el.scrollHeight === el.clientHeight)).toBe(true)
  const prefs = page.locator('summary').filter({ hasText: '提炼偏好' })
  await prefs.click()
  await page.locator('#reading-purpose').click()
  await page.getByRole('option', { name: '批判阅读' }).click()
  await page.locator('#custom-prompt').fill('说明作者的假设')
  await checkWidth(prefs.locator('..'))
  await prefs.click()
  await expect(prefs).toContainText('阅读目的：批判阅读')
  await expect(prefs).toContainText('已有补充说明')
  await page.locator('.scroll-container').first().evaluate(el => { el.scrollTop = el.scrollHeight })
  await checkBar(page, 45)
  await expect(page.locator('#run-limit')).toBeInViewport({ ratio: 1 })
  expect(await page.locator('#run-limit').evaluate(el =>
    el.getBoundingClientRect().bottom <= document.querySelector('[data-testid="run-decision-bar"]')!.getBoundingClientRect().top)).toBe(true)
})

test('没有配置时从 WebDAV、模型切换器和决策栏直达设置，关闭归还焦点', async ({ page, origin }) => {
  await page.route(origin + '/api/state', async route => {
    const response = await route.fetch()
    const json = await response.json()
    json.sections.ai.data = { providers: [], active: { providerId: '', modelId: '' }, defaultTemperature: 0 }
    delete json.sections.processing
    json.missing.push('processing')
    await route.fulfill({ response, json })
  })
  await login(page, origin)
  await expect(page.getByRole('radio', { name: /^文字总结模式/ })).toBeChecked()
  const checkSettings = async (button: Locator, name: string, trigger = button) => {
    await button.click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('tab', { name, selected: true })).toBeVisible()
    await checkWidth(dialog)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(trigger).toBeFocused()
  }
  await page.getByRole('button', { name: 'WebDAV', exact: true }).click()
  await expect(page.getByText('请先在设置中启用并配置WebDAV')).toBeVisible()
  await checkSettings(page.getByRole('button', { name: 'WebDAV配置' }), 'WebDAV配置')
  const switcher = page.getByRole('button', { name: /^当前模型：/ })
  await switcher.click()
  await checkSettings(page.getByRole('button', { name: '添加服务商', exact: true }), 'AI 服务商', switcher)
  await page.locator('input#file').setInputFiles({ name: '新书.md', mimeType: 'text/markdown', buffer: Buffer.from('阅读'.repeat(500)) })
  const bar = page.getByTestId('run-decision-bar')
  await expect(bar).toContainText('还没有可用的模型')
  await checkSettings(bar.getByRole('button', { name: '添加服务商' }), 'AI 服务商')
})

test('旧 EPUB 打开不调模型，提取版本、书级上下文和重新计费均能在窄屏核对', async ({ page, origin }) => {
  test.skip(page.viewportSize()?.width !== 390, '窄屏专项')
  await login(page, origin)
  const book = await makeEpub()
  try {
    // 模拟旧版已有摘要，保留明确的版本 1 标记。仅在该用例的临时浏览器上下文中写入。
    const bytes = await readFile(book.file)
    const head = createHash('sha256').update(bytes.subarray(0, 65536)).digest('hex')
    const id = createHash('sha256').update('c1|' + bytes.length + '|' + head).digest('hex').slice(0, 32)
    await page.evaluate(async id => {
      function put(dbName: string, store: string, key: string, value: unknown) {
        return new Promise<void>((resolve, reject) => {
          const open = indexedDB.open(dbName)
          open.onupgradeneeded = () => open.result.createObjectStore(store)
          open.onerror = () => reject(open.error)
          open.onsuccess = () => {
            const tx = open.result.transaction(store, 'readwrite')
            tx.objectStore(store).put(value, key)
            tx.oncomplete = () => { open.result.close(); resolve() }
            tx.onabort = () => reject(tx.error)
          }
        })
      }
      await put('juhua-extraction', 'marks', id, { version: 1, at: Date.now() })
      await put('fastReader-cache', 'entries', 'frc1:' + id + ':summary:1:prior', '旧章摘要')
    }, id)
    await page.locator('input#file').setInputFiles(book.file)
    const start = page.getByTestId('run-decision-bar').getByRole('button', { name: '开始处理' })
    await start.click()
    const version = page.getByTestId('extraction-version-dialog')
    await checkWidth(version)
    await expect(version.getByTestId('extraction-version-keep')).toBeInViewport()
    await version.getByRole('button', { name: '取消' }).click()
    await page.getByRole('button', { name: '配置', exact: true }).click()
    const settings = page.getByRole('dialog')
    await settings.getByRole('tab', { name: '处理设置' }).click()
    await settings.locator('#book-context-snapshot').click()
    await expect(settings.locator('#book-context-snapshot')).toBeChecked()
    await checkWidth(settings)
    await settings.getByRole('tab', { name: '导出导入' }).click()
    await expect(settings).toContainText('配置导出不含笔记、答题、复习、标签和书单')
    await expect(settings.getByRole('button', { name: '备份我的数据' })).toBeVisible()
    await checkWidth(settings)
    await page.keyboard.press('Escape')
    await expect(settings).toHaveCount(0)
    await start.click()
    const rebill = page.getByRole('alertdialog')
    await expect(rebill).toContainText('重新处理会重新计费')
    await checkWidth(rebill)
    await expect(rebill.getByTestId('book-context-rebill-estimate')).toBeVisible()
    await rebill.getByRole('button', { name: '取消' }).click()
    await expect(start).toBeEnabled()
  } finally {
    await book.dispose()
  }
})
