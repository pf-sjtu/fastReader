import { expect, test } from '@playwright/test'
import { startSmokeServer, TEST_PASSWORD } from './server'

test('书库 → 第二章笔记 → 刷新只读恢复 → 后退 → 前进', async ({ page, context }) => {
  const cfg = { enabled: true, serverUrl: 'https://dav.invalid', username: 'navigation-fixture',
    password: { hasSecret: true }, syncPath: '/fixture', browsePath: '/books' }
  // 已保存的处理偏好不应把云端摘要送进空白导图页。
  const server = await startSmokeServer({ webdav: cfg, processing: { processingMode: 'mindmap' } })
  const title = '导航夹具'
  const second = '第二章 海流'
  const narrow = page.viewportSize()?.width === 390
  let modelCalls = 0
  let reads = 0
  await context.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== server.origin) return route.abort()
    if (url.pathname === '/api/ai') {
      modelCalls++
      return route.abort()
    }
    if (url.pathname === '/api/covers') return route.fulfill({ json: { items: {} } })
    if (url.pathname.replace(/\/$/, '') !== '/api/dav') return route.continue()
    const path = decodeURIComponent(request.headers()['x-webdav-path'] ?? url.searchParams.get('path') ?? '')
    if (path.endsWith('/' + title + '-完整摘要.md')) {
      reads++
      const body = ['第一章 潮汐', second, '第三章 季风'].map(ch =>
        '### ' + ch + '\n\n' + '远洋航行需要持续记录风向与海水温度。'.repeat(180)).join('\n\n')
      return route.fulfill({ contentType: 'text/markdown; charset=utf-8',
        body: '# ' + title + '\n\n## 全书总结\n\n航海观测。\n\n## 章节摘要\n\n' + body + '\n' })
    }
    if (request.method() === 'PROPFIND') return route.fulfill({
      status: 207, contentType: 'application/xml',
      body: '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>' + encodeURI(path) +
        '</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>',
    })
    return route.fulfill({ status: 404 })
  })
  try {
    await page.goto(server.origin)
    await page.evaluate(({ scope, title }) => new Promise<void>((resolve, reject) => {
      // 首次普通打开关闭自动补齐。刷新前重新开启，验证恢复路径自身能够阻止付费。
      localStorage.setItem('juhua.study.auto', 'off')
      const db = indexedDB.open('juhua-library')
      db.onupgradeneeded = () => db.result.createObjectStore('index')
      db.onerror = () => reject(db.error)
      db.onsuccess = () => {
        const tx = db.result.transaction('index', 'readwrite')
        const path = '/books/' + title + '.epub'
        const updatedAt = Date.now()
        const entry = { path, title, size: 100, mtime: '', status: 'done', stale: false, missingScans: 0,
          summaryFile: title + '-完整摘要.md', updatedAt }
        tx.objectStore('index').put({ schemaVersion: 1, updatedAt, entries: { [path]: entry } }, scope)
        tx.oncomplete = () => { db.result.close(); resolve() }
        tx.onerror = () => reject(tx.error)
      }
    }), { scope: [cfg.serverUrl, cfg.username, cfg.syncPath, cfg.browsePath].join('|'), title })
    const login = async () => {
      await page.getByPlaceholder('请输入共享密码').fill(TEST_PASSWORD)
      await page.getByRole('button', { name: '登录', exact: true }).click()
    }
    await login()
    const search = page.getByPlaceholder('搜索书名或作者')
    await search.fill('导航')
    await page.locator('[data-book-card]').filter({ hasText: title }).click()
    const first = page.locator('#chapter-summary-cloud-0').getByRole('button', { name: '第一章 潮汐', exact: true })
    const card = page.locator('#chapter-summary-cloud-1').getByRole('button', { name: second, exact: true, includeHidden: true })
    await expect(first).toHaveAttribute('aria-expanded', 'true')
    await expect(page).toHaveURL(/#\/book\/[a-f0-9]+\?ch=1&tab=/)
    await page.keyboard.press('j')
    await expect(card).toHaveAttribute('aria-expanded', 'true')
    if (narrow) await page.getByRole('button', { name: '对照', exact: true }).click()
    const dock = page.locator('[data-slot="dock-list"]').filter({ visible: true })
    const tab = dock.getByRole('tab', { name: '笔记', exact: true })
    const more = dock.getByRole('button', { name: '更多', exact: true })
    await expect(tab.or(more).first()).toBeVisible()
    if (await tab.isVisible()) await tab.click()
    else {
      await more.click()
      await page.getByRole('menuitem', { name: '笔记', exact: true }).click()
    }
    await expect(page).toHaveURL(/#\/book\/[a-f0-9]+\?ch=2&tab=notes$/)
    const url = page.url()
    await page.evaluate(() => localStorage.removeItem('juhua.study.auto'))
    await context.clearCookies()
    const previousReads = reads
    await page.reload()
    await login()
    await expect(card).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('tabpanel', { name: '笔记', exact: true })).toBeVisible()
    expect(reads).toBeGreaterThan(previousReads)
    await expect(page).toHaveURL(url)
    if (narrow) {
      await page.goBack()
      await expect(page.getByRole('dialog', { name: '对照', exact: true })).toBeHidden()
      await expect(page).toHaveURL(url)
      await page.getByRole('button', { name: '对照', exact: true }).click()
      await page.keyboard.press('Escape')
      await expect.poll(() => page.evaluate(() => !!history.state?.drawer)).toBe(false)
    }
    await page.goBack()
    await expect(page).toHaveURL(/#\/library$/)
    await expect(search).toHaveValue('导航')
    await page.goForward()
    await expect(page).toHaveURL(url)
    await expect(card).toHaveAttribute('aria-expanded', 'true')
    expect(modelCalls).toBe(0)
  } finally {
    await context.close()
    await server.close()
  }
})
