import { gzipSync } from 'node:zlib'
import { expect, test } from '@playwright/test'
import { startSmokeServer, TEST_PASSWORD } from './server'

test('复习入口、复习会话与书库今日待复习行在 390px 下无横向溢出且全程零模型调用', async ({ page, context }, testInfo) => {
  test.skip(page.viewportSize()?.width !== 390, '此用例校验 390px 复习布局')
  const cfg = {
    enabled: true,
    serverUrl: 'https://dav.invalid',
    username: 'review-390-e2e',
    password: { hasSecret: true },
    syncPath: '/fixture',
    browsePath: '/books',
  }
  const server = await startSmokeServer({ webdav: cfg, processing: { processingMode: 'summary' } })
  const title = '长书名复习样本——用于检验窄屏换行与截断行为'
  const bookPath = `/books/${title}.epub`
  const today = '2026-01-01'
  let modelCalls = 0
  const external: string[] = []
  const appErrors: string[] = []

  const now = Date.now()
  const reviewEnvelope = gzipSync(Buffer.from(JSON.stringify({
    kind: 'review',
    schema: 2,
    bookKey: `${title}|`,
    title,
    inputsFp: '',
    createdAt: now,
    updatedAt: now,
    data: {
      cards: [{
        id: 'term:0',
        front: '什么是莱特纳间隔复习（Leitner System）？请结合超长不可断英文标识 superlongunbreakabletokenexample12345678901234567890 说明',
        back: '按掌握程度把卡片分入 6 个复习盒，记住后升级延长间隔，遗忘后回到第 1 盒。',
        box: 1,
        due: today,
        reviews: 0,
        lapses: 0,
        sourceStale: false,
        updatedAt: now,
      }],
    },
  })))

  page.on('console', async (event) => {
    if (!event.text().startsWith('[ErrorBoundary]')) return
    const info = await event.args()[2]?.jsonValue() as { componentStack?: string } | undefined
    appErrors.push(info?.componentStack ?? event.text())
  })

  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== server.origin) {
      external.push(url.origin)
      return route.abort()
    }
    if (url.pathname === '/api/ai') {
      modelCalls++
      return route.abort()
    }
    if (url.pathname.replace(/\/$/, '') === '/api/dav') {
      const path = decodeURIComponent(request.headers()['x-webdav-path'] ?? url.searchParams.get('path') ?? '')
      if (path.endsWith('/review.json.gz')) {
        if (request.method() === 'PUT') return route.fulfill({ status: 204, headers: { etag: '"rev-2"' } })
        return route.fulfill({ contentType: 'application/gzip', body: reviewEnvelope, headers: { etag: '"rev-1"' } })
      }
      if (path.endsWith(`/${title}-完整摘要.md`)) {
        return route.fulfill({
          contentType: 'text/markdown; charset=utf-8',
          body: `# ${title}\n\n## 全书总结\n\n综述内容。\n\n## 章节摘要\n\n### 第一章 复习基础\n\n摘要正文。\n`,
        })
      }
      if (request.method() === 'PROPFIND') {
        const fileHref = encodeURI(`${path.replace(/\/$/, '')}/${title}-完整摘要.md`)
        return route.fulfill({
          status: 207,
          contentType: 'application/xml',
          body: `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>${encodeURI(path)}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response><d:response><d:href>${fileHref}</d:href><d:propstat><d:prop><d:getcontentlength>128</d:getcontentlength><d:getlastmodified>Mon, 07 Dec 2026 00:00:00 GMT</d:getlastmodified><d:resourcetype/></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`,
        })
      }
      return route.fulfill({ status: 404 })
    }
    return route.continue()
  })

  try {
    await page.goto(server.origin)
    const scope = `${cfg.serverUrl}|${cfg.username}|${cfg.syncPath}|${cfg.browsePath}`
    await page.evaluate(async ({ scope, title, bookPath, today }) => {
      await new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('juhua-library')
        req.onupgradeneeded = () => req.result.createObjectStore('index')
        req.onerror = () => reject(req.error)
        req.onsuccess = () => {
          const db = req.result
          const tx = db.transaction('index', 'readwrite')
          tx.objectStore('index').put({
            schemaVersion: 1,
            updatedAt: Date.now(),
            entries: {
              [bookPath]: {
                path: bookPath,
                title,
                size: 1,
                mtime: '',
                status: 'done',
                summaryFile: `${title}-完整摘要.md`,
                stale: false,
                missingScans: 0,
                updatedAt: Date.now(),
                reviewSummary: { due: 1, next: today, at: Date.now(), byDay: { [today]: 1 } },
              },
            },
          }, scope)
          tx.onerror = () => { db.close(); reject(tx.error) }
          tx.oncomplete = () => { db.close(); resolve() }
        }
      })
    }, { scope, title, bookPath, today })

    await page.getByPlaceholder('请输入共享密码').fill(TEST_PASSWORD)
    await page.getByRole('button', { name: '登录', exact: true }).click()

    // 1. 书库「今日待复习」行
    const dueSection = page.locator('section[aria-label="今日待复习"]')
    await expect(dueSection).toBeVisible()
    const libraryOverflow = await page.evaluate(() => ({
      viewport: window.innerWidth,
      pageWidth: document.documentElement.scrollWidth,
    }))
    expect(libraryOverflow.pageWidth).toBe(390)

    // 2. 从待复习入口只读打开书，零模型调用
    await dueSection.getByRole('button', { name: new RegExp(title) }).click()
    await expect(page.getByText('摘要正文。')).toBeVisible()

    // 3. 390px 窄屏打开底部「对照」抽屉，切换到「速读」页签检查复习入口
    const dockBtn = page.getByRole('button', { name: '对照', exact: true })
    if (await dockBtn.isVisible()) {
      await dockBtn.click()
    }
    const directStudyTab = page.getByRole('tab', { name: /速读/ })
    if (await directStudyTab.isVisible()) {
      await directStudyTab.click()
    } else {
      await page.locator('[data-slot="dock-list"]').getByRole('button', { name: '更多', exact: true }).click()
      await page.getByRole('menuitem', { name: /速读/ }).click()
    }
    const reviewEntry = page.locator('section[aria-label="复习本书"]')
    await expect(reviewEntry).toBeVisible()
    await expect(reviewEntry.getByRole('button', { name: '开始复习' })).toBeVisible()
    const entryWidth = await page.evaluate(() => document.documentElement.scrollWidth)
    expect(entryWidth).toBe(390)

    // 4. 打开复习会话弹窗，校验单列与 390px 不溢出，翻面并完成评分
    await reviewEntry.getByRole('button', { name: '开始复习' }).click()
    const dialog = page.getByRole('dialog', { name: '复习' })
    await expect(dialog).toBeVisible()
    const beforeFlip = await dialog.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      columns: getComputedStyle(el).gridTemplateColumns.split(' ').length,
      maxRight: Math.max(...Array.from(el.querySelectorAll('*'), (node) => node.getBoundingClientRect().right)),
      pageWidth: document.documentElement.scrollWidth,
    }))
    expect(beforeFlip.columns).toBe(1)
    expect(beforeFlip.scrollWidth).toBe(beforeFlip.clientWidth)
    expect(beforeFlip.maxRight).toBeLessThanOrEqual(390.5)
    expect(beforeFlip.pageWidth).toBe(390)

    await dialog.getByRole('button', { name: '翻面' }).click()
    await expect(dialog.getByText('按掌握程度把卡片分入 6 个复习盒')).toBeVisible()
    const afterFlip = await dialog.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      maxRight: Math.max(...Array.from(el.querySelectorAll('*'), (node) => node.getBoundingClientRect().right)),
    }))
    expect(afterFlip.scrollWidth).toBe(afterFlip.clientWidth)
    expect(afterFlip.maxRight).toBeLessThanOrEqual(390.5)

    await dialog.getByRole('button', { name: '记得' }).click()
    await expect(dialog.getByText('本次复习了 1 张卡片')).toBeVisible()
    await dialog.getByRole('button', { name: '完成' }).click()
    await expect(dialog).toBeHidden()
    await testInfo.attach('390px 复习布局测量', {
      contentType: 'application/json',
      body: JSON.stringify({ libraryOverflow, entryWidth, beforeFlip, afterFlip }),
    })
    expect(modelCalls).toBe(0)
  } finally {
    await context.close()
    await server.close()
    expect(external).toEqual([])
    expect(appErrors).toEqual([])
  }
})
