import { expect, test, type Page } from '@playwright/test'
import { installAiStub } from './aiStub'
import { chapters, makeEpub } from './fixtures/makeEpub'
import { startSmokeServer, TEST_PASSWORD } from './server'

const entry = (page: Page) => page.getByRole('button', { name: '继续处理《灯塔观测手记》' })

async function preview(page: Page, file: string) {
  await entry(page).click()
  const dialog = page.getByRole('dialog', { name: '继续处理《灯塔观测手记》' })
  await dialog.locator('input[type="file"]').setInputFiles(file)
  const proceed = dialog.getByRole('button', { name: '确认继续' })
  await expect(proceed).toBeEnabled()
  await proceed.focus()
  await expect(proceed).toBeFocused()
  expect(await dialog.evaluate(el => el.scrollWidth === el.clientWidth &&
    [...el.querySelectorAll('*')].every(child => child.getBoundingClientRect().right <= innerWidth + 1))).toBe(true)
  return dialog
}

for (const interruption of ['章节在途', '书级步骤', '缓存清空'] as const) {
  test('中断恢复 · ' + interruption, async ({ page, context }) => {
    const server = await startSmokeServer({ processing: { processingMode: 'summary', chapterConcurrency: 1, enableNotification: false } })
    const book = await makeEpub()
    const stub = await installAiStub(context)
    const calls: number[] = []
    let pending = false
    let resume!: () => void
    const blocked = new Promise<void>(resolve => { resume = resolve })
    let finish!: () => void
    const racing = new Promise<void>(resolve => { finish = resolve })
    // 先挂起原页面的一次网络请求，再刷新。其余请求全部交给本机固定响应。
    await context.route(url => url.pathname === '/api/ai', async route => {
      const prompt = route.request().postData() ?? ''
      const index = prompt.includes('章节标题：') ? chapters.findIndex(ch => prompt.includes(ch.marker)) : -1
      if (index >= 0) calls.push(index)
      const stop = interruption === '章节在途' ? index === 2 : prompt.includes('任务：分析以下各章节之间的关系')
      if (!pending && stop) {
        pending = true
        await blocked
        await route.abort().catch(() => {})
        return
      }
      // 给另一个确认动作留出竞争窗口，直到它明确收到锁冲突。
      if (stop && interruption === '书级步骤') await racing
      await route.fallback()
    })
    try {
      await page.goto(server.origin)
      await page.getByPlaceholder('请输入共享密码').fill(TEST_PASSWORD)
      await page.getByRole('button', { name: '登录', exact: true }).click()
      await page.locator('input#file').setInputFiles(book.file)
      await page.getByRole('radio', { name: '全选所有章节' }).click()
      await page.getByRole('button', { name: '开始处理', exact: true }).click()
      await expect.poll(() => pending).toBe(true)
      expect(calls).toEqual([0, 1, 2])
      if (interruption === '章节在途') {
        const completed = page.getByRole('button', { name: /查看已完成章/ })
        await expect(completed).toContainText('(2)')
        await completed.press('Enter')
        await expect(page.getByRole('menuitem')).toHaveCount(2)
        await page.keyboard.press('Enter')
        await expect(page.getByRole('menu')).toHaveCount(0)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        const other = await context.newPage()
        await other.goto(server.origin)
        await entry(other).click()
        await other.getByRole('dialog').locator('input[type="file"]').setInputFiles(book.file)
        await expect(other.getByRole('alert')).toContainText('该任务正在另一个标签页运行')
        await other.close()
      }
      page.on('dialog', dialog => dialog.accept())
      await page.reload()
      resume()
      await expect(entry(page)).toBeVisible()
      if (interruption === '缓存清空') {
        await page.evaluate(async () => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const req = indexedDB.open('fastReader-cache')
            req.onsuccess = () => resolve(req.result)
            req.onerror = () => reject(req.error)
          })
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction('entries', 'readwrite')
            tx.objectStore('entries').clear()
            tx.oncomplete = () => resolve()
            tx.onabort = () => reject(tx.error)
          })
          db.close()
        })
      }
      const before = { ...stub.calls }
      const dialog = await preview(page, book.file)
      const reused = interruption === '章节在途' ? 2 : interruption === '书级步骤' ? 3 : 0
      await expect(dialog).toContainText('当前可复用 ' + reused + ' 章，仍需处理 ' + (3 - reused) + ' 章')
      if (interruption === '缓存清空') await expect(dialog).toContainText('3 章无法复用')
      expect(stub.calls).toEqual(before)
      expect(calls).toEqual([0, 1, 2])
      let owner = page
      if (interruption === '书级步骤') {
        const other = await context.newPage()
        await other.goto(server.origin)
        const second = await preview(other, book.file)
        await Promise.all([dialog, second].map(d => d.getByRole('button', { name: '确认继续' }).click()))
        await expect.poll(async () => (await Promise.all([page, other].map(p =>
          p.getByText('该任务正在另一个标签页运行。', { exact: true }).isVisible(),
        ))).filter(Boolean).length).toBe(1)
        if (await dialog.getByText('该任务正在另一个标签页运行。', { exact: true }).isVisible()) owner = other
        finish()
      } else {
        await dialog.getByRole('button', { name: '确认继续' }).press('Enter')
      }
      await expect(owner.locator('[id^="chapter-summary-"]')).toHaveCount(3)
      await expect(owner.getByRole('button', { name: '中止', exact: true })).toBeHidden()
      await expect.poll(() => stub.calls.overall).toBe(1)
      expect(stub.calls.connections).toBe(1)
      expect(calls).toEqual([0, 1, 2, ...[0, 1, 2].slice(reused)])
      await owner.reload()
      await expect(owner.locator('input#file')).toBeAttached()
      await expect(entry(owner)).toHaveCount(0)
      expect(stub.external).toEqual([])
      expect(stub.unexpected).toEqual([])
    } finally {
      resume()
      finish()
      await context.close()
      await book.dispose()
      await server.close()
    }
  })
}
