import { verifiedDav } from './fixtures/verifiedDav'
import { readFile } from 'node:fs/promises'
import { expect, test as base, type Locator, type Page } from '@playwright/test'
import { makeDocx } from '../fixtures/doc-import/make-docx'
import { installAiStub, summaries } from './aiStub'
import { chapters, makeEpub } from './fixtures/makeEpub'
import { davConfig, installImportDav, scanPdf } from './fixtures/importReuse'
import { startSmokeServer, TEST_PASSWORD } from './server'

const test = base.extend<{ cloud: boolean; site: { origin: string; ai: Awaited<ReturnType<typeof installAiStub>> } }>({
  cloud: false,
  site: async ({ page, context, cloud }, provide) => {
    const server = await startSmokeServer({
      webdav: cloud ? davConfig : undefined,
      processing: { processingMode: 'summary', chapterConcurrency: 1, enableNotification: false },
    })
    const ai = await installAiStub(context)
    try {
      if (cloud) await verifiedDav(page, davConfig.username, [davConfig.syncPath, davConfig.browsePath])
      await page.addInitScript(() => localStorage.setItem('juhua.study.auto', 'off'))
      await provide({ origin: server.origin, ai })
    } finally {
      await context.close()
      await server.close()
      expect(ai.external).toEqual([])
      expect(ai.unexpected).toEqual([])
    }
  },
})

async function login(page: Page, origin: string) {
  await page.goto(origin)
  await page.getByPlaceholder('请输入共享密码').fill(TEST_PASSWORD)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('tab', { name: '设置', exact: true })).toBeVisible()
}

async function fits(node: Locator) {
  await expect(node).toBeVisible()
  await expect.poll(() => node.evaluate(el => el.scrollWidth === el.clientWidth &&
    [el, ...el.querySelectorAll('*')].every(child => child.getBoundingClientRect().right <= innerWidth + 0.5))).toBe(true)
}

const article = '<html><head><title>港口观测手记</title></head><body><article>' +
  chapters.map(ch => '<h2>' + ch.title + '</h2><p>' + ch.marker + ch.body.repeat(6) + '</p>').join('') +
  '</article></body></html>'

async function openBook(page: Page, title: string) {
  await page.getByRole('tab', { name: '书库', exact: true }).click()
  const refresh = page.getByRole('button', { name: '刷新书库', exact: true })
  await refresh.click()
  await expect(refresh).toBeEnabled()
  const shelf = page.getByRole('region', { name: '我的书库' })
  await shelf.getByRole('button', { name: new RegExp(title) }).first().click()
}

async function processAll(page: Page) {
  await page.getByRole('radio', { name: '全选所有章节' }).click()
  await page.getByRole('button', { name: '开始处理', exact: true }).click()
  await page.mouse.move(0, 0)
  const version = page.getByTestId('extraction-version-dialog')
  const card = page.locator('[id^="chapter-summary-"]').first()
  await expect(version.or(card).first()).toBeVisible()
  if (await version.isVisible()) {
    await fits(version)
    await version.getByTestId('extraction-version-keep').click()
  }
}

async function readSource(page: Page) {
  const card = page.locator('[id^="chapter-summary-"]').first()
  await expect(card).toContainText(summaries[0])
  await card.getByRole('button', { name: '阅读原文' }).click()
  await expect(page.getByText(chapters[0].marker, { exact: false }).first()).toBeVisible()
}

async function reopenResult(page: Page, title: string, site: { origin: string; ai: Awaited<ReturnType<typeof installAiStub>> }) {
  const calls = { ...site.ai.calls }
  await page.goto(site.origin)
  await openBook(page, title)
  await readSource(page)
  expect(site.ai.calls).toEqual(calls)
}

test.describe('本机 DAV 书库', () => {
  test.use({ cloud: true })

  test('按目录验证写入的入口可键盘访问，打开设置不触发写入', async ({ page, site }) => {
    const writes: string[] = []
    page.on('request', r => {
      if (r.url().includes('/api/dav') && ['PUT', 'DELETE', 'MKCOL'].includes(r.method())) writes.push(r.method())
    })
    await installImportDav(page, site.origin)
    await login(page, site.origin)
    await page.getByRole('button', { name: '检查 WebDAV 设置', exact: true }).press('Enter')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('tab', { name: /WebDAV/ }).press('Enter')
    for (const dir of ['/results', '/books']) {
      const verify = dialog.getByRole('button', { name: '验证写入 ' + dir })
      await expect(verify).toBeEnabled()
      await verify.focus()
      await expect(verify).toBeFocused()
    }
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
    expect(writes).toEqual([])
  })

  test('网页首次导入后中断，续跑自动下载原文，无需选择本地文件', async ({ page, site }) => {
    const dav = await installImportDav(page, site.origin)
    await page.route(site.origin + '/api/fetch-page', route =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: article }))
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    let interrupted = false
    await page.route(url => url.origin === site.origin && url.pathname === '/api/ai', async route => {
      if (!interrupted && route.request().postData()?.includes(chapters[2].marker)) {
        interrupted = true
        await hold
        return route.abort().catch(() => {})
      }
      await route.fallback()
    })
    await login(page, site.origin)
    await page.getByRole('tab', { name: '设置', exact: true }).click()
    await page.getByTestId('open-import-dialog').click()
    const dialog = page.getByTestId('import-dialog')
    await dialog.locator('#import-url').fill('https://example.invalid/book')
    await dialog.getByRole('button', { name: '抓取' }).click()
    await dialog.getByTestId('import-confirm').click()
    try {
      await processAll(page)
      await expect.poll(() => interrupted).toBe(true)
      page.on('dialog', alert => alert.accept())
      await page.reload()
    } finally {
      release()
    }
    const name = '继续处理《港口观测手记》'
    await page.getByRole('button', { name }).click()
    const recovery = page.getByRole('dialog', { name })
    await expect(recovery.locator('input[type=file]')).toHaveCount(0)
    await expect(recovery).toContainText('当前可复用 2 章，仍需处理 1 章')
    expect(dav.gets).toContain('/books/港口观测手记.md')
    expect(site.ai.calls.chapter).toBe(2)
    await recovery.getByRole('button', { name: '确认继续' }).click()
    await expect.poll(() => dav.files.get('/results/港口观测手记-完整摘要.md')?.toString()).toContain(summaries[2])
    expect(site.ai.calls.chapter).toBe(3)
  })

  test('网页预览、保存和重名保护，处理后刷新工作台及从书库读回原文', async ({ page, site }) => {
    const dav = await installImportDav(page, site.origin)
    const title = '港口观测手记'
    const path = '/books/' + title + '.md'
    const url = 'https://example.invalid/' + 'a'.repeat(350)
    const fetched: string[] = []
    await page.route(site.origin + '/api/fetch-page', route => {
      fetched.push(route.request().postDataJSON().url)
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: article })
    })
    await login(page, site.origin)
    await page.getByRole('tab', { name: '设置', exact: true }).click()
    const dialog = page.getByTestId('import-dialog')
    const preview = async () => {
      await page.getByTestId('open-import-dialog').click()
      await dialog.locator('#import-url').fill(url)
      await fits(dialog)
      await dialog.getByRole('button', { name: '抓取' }).click()
      await expect(dialog.getByTestId('import-preview')).toContainText(url)
      await expect(dialog.getByTestId('import-summary')).toContainText('切成 3 章')
      await fits(dialog)
    }
    await preview()
    await dialog.getByRole('button', { name: '取消' }).click()
    expect(dav.files.has(path)).toBe(false)
    await preview()
    await dialog.getByTestId('import-confirm').click()
    await expect(page.locator('#chapter-list')).toBeVisible()
    const stored = dav.files.get(path)?.toString()
    expect(stored).toContain(url)
    expect(stored).toContain(chapters[2].marker)
    await page.getByRole('button', { name: '更换', exact: true }).click()
    await preview()
    await dialog.getByTestId('import-confirm').click()
    await expect(dialog.getByRole('button', { name: '另存为 ' + title + ' (2).md' })).toBeVisible()
    await fits(dialog)
    await dialog.getByRole('button', { name: '打开已有的' }).click()
    await expect(dialog).toBeHidden()
    expect(fetched).toEqual([url, url, url])
    expect(dav.puts.filter(p => p.path === path)).toEqual([{ path, condition: '*' }])
    expect(dav.files.get(path)?.toString()).toEqual(stored)
    expect(site.ai.calls.chapter).toBe(0)
    await processAll(page)
    await expect.poll(() => dav.files.has('/results/' + title + '-完整摘要.md')).toBe(true)
    await expect(page.getByRole('button', { name: '中止', exact: true })).toBeHidden()
    expect(site.ai.calls.chapter).toBe(3)
    // 先原地刷新。直接从书库重开会重新提供路径，掩盖导入时没有登记 WebDAV 来源的错误。
    await expect.poll(() => page.evaluate(() => history.state?.running)).toBe(false)
    const calls = { ...site.ai.calls }
    const before = dav.gets.filter(p => p === path).length
    await page.reload()
    await readSource(page)
    expect(dav.gets.filter(p => p === path).length).toBeGreaterThan(before)
    expect(site.ai.calls).toEqual(calls)
    await reopenResult(page, title, site)
  })

  test('书库 EPUB 中止后重新下载只处理第三章，完整结果重开零调用', async ({ page, site }) => {
    const dav = await installImportDav(page, site.origin)
    const title = '灯塔观测手记'
    const path = '/books/' + title + '.epub'
    const epub = await makeEpub()
    try {
      dav.files.set(path, await readFile(epub.file))
    } finally {
      await epub.dispose()
    }
    const sent: number[] = []
    let release!: () => void
    const hold = new Promise<void>(resolve => { release = resolve })
    await page.route(url => url.origin === site.origin && url.pathname === '/api/ai', async route => {
      const prompt = route.request().postData() ?? ''
      const index = prompt.includes('章节标题：') ? chapters.findIndex(ch => prompt.includes(ch.marker)) : -1
      if (index >= 0) sent.push(index)
      if (index === 2 && sent.length === 3) {
        await hold
        return route.abort().catch(() => {})
      }
      await route.fallback()
    })
    await login(page, site.origin)
    await openBook(page, title)
    await processAll(page)
    try {
      await expect.poll(() => sent).toEqual([0, 1, 2])
      await page.getByRole('button', { name: '中止', exact: true }).click()
      await page.getByRole('alertdialog').getByRole('button', { name: '中止', exact: true }).click()
    } finally {
      release()
    }
    await expect(page.getByRole('button', { name: '中止', exact: true })).toBeHidden()
    expect(site.ai.calls.chapter).toBe(2)
    await page.goto(site.origin)
    await openBook(page, title)
    await processAll(page)
    await expect.poll(() => dav.files.get('/results/' + title + '-完整摘要.md')?.toString()).toContain(summaries[2])
    expect(sent).toEqual([0, 1, 2, 2])
    expect(dav.gets.filter(p => p === path).length).toBeGreaterThanOrEqual(2)
    await reopenResult(page, title, site)
    expect(sent).toEqual([0, 1, 2, 2])
  })
})

test('本地 HTML 和 DOCX 分别预览、取消与无 WebDAV 打开', async ({ page, site }) => {
  await login(page, site.origin)
  const dialog = page.getByTestId('import-dialog')
  await page.getByTestId('open-import-dialog').click()
  await expect(dialog.getByRole('tab')).toHaveCount(3)
  await dialog.getByRole('tab', { name: 'HTML' }).click()
  const file = dialog.locator('input[type=file]')
  await file.setInputFiles({ name: '观测.html', mimeType: 'text/html', buffer: Buffer.from(article) })
  await expect(dialog.getByTestId('import-summary')).toContainText('切成 3 章')
  expect((await dialog.getByTestId('import-preview').innerText()).length).toBe(2000)
  await fits(dialog)
  await dialog.getByRole('button', { name: '取消' }).click()
  await page.getByTestId('open-import-dialog').click()
  await dialog.getByRole('tab', { name: 'DOCX' }).click()
  await expect(file).toHaveAttribute('accept', '.docx')
  const doc = await makeDocx(chapters.flatMap(ch => [{ kind: 'h1' as const, text: ch.title }, { text: ch.body }]))
  await file.setInputFiles({ name: '观测.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from(doc) })
  await expect(dialog.getByTestId('import-summary')).toContainText('切成 3 章')
  await expect(dialog).toContainText('WebDAV 未配置')
  await dialog.getByTestId('import-confirm').click()
  await expect(page.locator('#chapter-list').getByRole('checkbox')).toHaveCount(3)
  await expect(page.getByText(/原文没有留存/).first()).toBeVisible()
  expect(Object.values(site.ai.calls).every(n => n === 0)).toBe(true)
})

test('明确拒绝图片时试探停止，界面不暴露模型上游细节', async ({ page, site }) => {
  let attempts = 0
  await page.route(url => url.origin === site.origin && url.pathname === '/api/ai', async route => {
    attempts++
    await route.fulfill({ status: 400, headers: { 'X-Juhua-Error-Source': 'upstream' },
      json: { error: { message: 'This model does not support image inputs. fixture-private-detail' } } })
  })
  await login(page, site.origin)
  await page.locator('input#file').setInputFiles(await scanPdf(page, 2))
  await page.getByTestId('ocr-trial').click()
  await page.getByTestId('ocr-confirm-go').click()
  await expect(page.getByTestId('ocr-panel')).toContainText('当前模型不接受图片输入，识别已停止')
  await expect(page.locator('body')).not.toContainText('fixture-private-detail')
  expect(attempts).toBe(1)
})

test('纯图片 PDF 先试 1 页，确认剩余页、仅重试失败页，重开复用', async ({ page, site }) => {
  const images: string[] = []
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  await page.route(url => url.origin === site.origin && url.pathname === '/api/ai', async route => {
    const body = route.request().postDataJSON()
    const image = body.messages.flatMap((m: { content: unknown }) => m.content)
      .find((part: { type?: string }) => part.type === 'image_url')?.image_url.url
    if (!image) return route.fallback()
    const n = images.push(image)
    if (n === 2) return route.fulfill({ status: 400, json: { error: { message: 'image too large' } } })
    if (n === 3) await hold
    return route.fulfill({ json: { model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: chapters[0].body.repeat(4) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 } } })
  })
  await login(page, site.origin)
  const pdf = await scanPdf(page, 3)
  await page.locator('input#file').setInputFiles(pdf)
  const panel = page.getByTestId('ocr-panel')
  const confirm = page.getByTestId('ocr-confirm')
  const go = page.getByTestId('ocr-confirm-go')
  await panel.getByTestId('ocr-trial').click()
  await expect(confirm).toContainText('待识别 1 页')
  await expect(confirm).toContainText('价格未知')
  await fits(confirm)
  await confirm.getByRole('button', { name: '取消' }).click()
  expect(images).toHaveLength(0)
  await panel.getByTestId('ocr-trial').click()
  await go.click()
  await expect(panel).toContainText('已识别 1 页')
  await panel.locator('#ocr-from').fill('2')
  await panel.getByTestId('ocr-start').click()
  await expect(confirm).toContainText('待识别 2 页')
  await expect(confirm).toContainText('起始页 2 · 结束页 3')
  expect(images).toHaveLength(1)
  await go.click()
  try {
    await expect(panel.getByRole('status')).toContainText('失败 1 页')
    await fits(panel)
  } finally {
    release()
  }
  await expect(panel).toContainText('第 2 页：请求失败')
  await expect(panel.getByRole('button', { name: '忽略失败页继续' })).toBeEnabled()
  await panel.getByRole('button', { name: '只重试失败页' }).click()
  await expect(confirm).toContainText('待识别 1 页')
  await go.click()
  await expect(page.locator('#chapter-list')).toBeVisible()
  expect(images).toHaveLength(4)
  expect(images[3] === images[1]).toBe(true)
  expect(new Set(images).size).toBe(3)
  expect(images.every(url => url.startsWith('data:image/jpeg;base64,/9j/') && Buffer.from(url.split(',')[1], 'base64').length <= 1.5 * 1024 * 1024)).toBe(true)
  const longEdge = await page.evaluate(async url => {
    const data = Uint8Array.from(atob(url.split(',')[1]), c => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([data], { type: 'image/jpeg' }))
    const size = Math.max(bitmap.width, bitmap.height)
    bitmap.close()
    return size
  }, images[0])
  expect(longEdge).toBe(1600)
  await page.reload()
  await page.locator('input#file').setInputFiles(pdf)
  await expect(page.locator('#chapter-list')).toBeVisible()
  expect(images).toHaveLength(4)
  expect(Object.values(site.ai.calls).every(n => n === 0)).toBe(true)
})
