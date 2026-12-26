import { verifiedDav } from './fixtures/verifiedDav'
import { expect, test } from '@playwright/test'
import { startSmokeServer, TEST_MODEL, TEST_PASSWORD } from './server'

test('六书对照在 390px 内横滚，确认前和缓存命中零模型调用，出处打开总结', async ({ page, context }, testInfo) => {
  test.skip(page.viewportSize()?.width !== 390, '此用例校验 390px 布局')
  const cfg = { enabled: true, serverUrl: 'https://dav.invalid', username: 'cross-study-e2e',
    password: { hasSecret: true }, syncPath: '/fixture', browsePath: '/books' }
  await verifiedDav(page, cfg.username, [cfg.syncPath])
  const server = await startSmokeServer({ webdav: cfg })
  const names = Array.from({ length: 6 }, (_, i) => `跨书测试样本 ${i + 1}`)
  const paths = names.map((name) => `/books/${name}.epub`)
  const sourceTitle = '第二章 科举制度'
  const sourceSummary = '考核程序、名额和级别都被记录在案。'
  let modelCalls = 0
  let cloud: Buffer | null = null
  const external: string[] = []
  const sourceDownloads: string[] = []
  const appErrors: string[] = []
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
      const body = request.postDataJSON()
      expect(body.response_format?.json_schema?.name).toBe('cross_book_compare')
      const claim = { text: '程序、名额和级别可核对。', cites: [`【${names[0]} · ${sourceTitle}】`] }
      const response = { rows: [{ label: '制度', cells: [claim, { text: '无依据主张', cites: [] }, null, null, null, null] }],
        overview: { consensus: null, disagreement: null, unique: claim } }
      return route.fulfill({ json: { model: TEST_MODEL, choices: [{ message: { content: JSON.stringify(response) }, finish_reason: 'stop' }] } })
    }
    if (url.pathname.replace(/\/$/, '') === '/api/dav') {
      const path = decodeURIComponent(request.headers()['x-webdav-path'] ?? url.searchParams.get('path') ?? '')
      if (path.endsWith('.epub')) sourceDownloads.push(path)
      if (/\/\.juhua\/cross\/compare-[a-z0-9]+\.json\.gz$/.test(path)) {
        if (request.method() === 'PUT') {
          expect(request.headers()['if-none-match']).toBe('*')
          if (cloud) return route.fulfill({ status: 412 })
          cloud = request.postDataBuffer()
          return route.fulfill({ status: 201 })
        }
        if (cloud) return route.fulfill({ contentType: 'application/gzip', body: cloud, headers: { etag: '"fixture"' } })
      }
      if (path.endsWith(`/${names[0]}-完整摘要.md`)) {
        const introduction = '开篇交代研究材料和史料的年代。'.repeat(120)
        return route.fulfill({ contentType: 'text/markdown; charset=utf-8', body: `# ${names[0]}\n\n## 全书总结\n\n总述。\n\n## 章节摘要\n\n### 第一章 绪论\n\n${introduction}\n\n### ${sourceTitle}\n\n${sourceSummary}\n` })
      }
      if (request.method() === 'PROPFIND') {
        return route.fulfill({ status: 207, contentType: 'application/xml', body:
          `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>${encodeURI(path)}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>` })
      }
      return route.fulfill({ status: 404 })
    }
    return route.continue()
  })

  try {
    await page.goto(server.origin)
    const scope = `${cfg.serverUrl}|${cfg.username}|${cfg.syncPath}|${cfg.browsePath}`
    await page.evaluate(async ({ scope, names, paths, sourceTitle, sourceSummary }) => {
      const populate = (dbName: string, tableName: string, rows: { key: IDBValidKey; value: unknown }[]) =>
        new Promise<void>((resolve, reject) => {
          const req = indexedDB.open(dbName)
          req.onupgradeneeded = () => req.result.createObjectStore(tableName)
          req.onerror = () => reject(req.error)
          req.onsuccess = () => {
            const db = req.result
            const tx = db.transaction(tableName, 'readwrite')
            const table = tx.objectStore(tableName)
            for (const { key, value } of rows) table.put(value, key)
            tx.onerror = () => { db.close(); reject(tx.error) }
            tx.oncomplete = () => { db.close(); resolve() }
          }
        })
      const now = Date.now()
      const entries = Object.fromEntries(names.map((title, i) => [paths[i], { path: paths[i], title, size: 1, mtime: '',
        status: 'done', summaryFile: `${title}-完整摘要.md`, stale: false, missingScans: 0, updatedAt: now }]))
      await Promise.all([
        populate('juhua-crossbook', 'index', names.map((title, i) => ({ key: [scope, 'book', `${title}-完整摘要.md`],
          value: { updatedAt: now, data: { id: `${title}-完整摘要.md`, fileName: `${title}.epub`, title, author: '', bookKey: `${title}|`,
            contentHash: `hash-${i}`, chapters: [
              ...(i === 0 ? [{ title: '第一章 绪论', text: '开篇交代研究材料和史料的年代。', sourceId: 'chapter-0' }] : []),
              { title: i === 5 ? '商贸史' : sourceTitle, text: i === 5 ? '海运贸易' : sourceSummary, sourceId: i === 0 ? 'chapter-1' : 'chapter-0' },
            ],
            overall: '总述。', connections: '', inlineEntities: [], entities: [] } } }))),
        populate('juhua-library', 'index', [{ key: scope, value: { schemaVersion: 1, updatedAt: now, entries } }]),
      ])
    }, { scope, names, paths, sourceTitle, sourceSummary })
    await page.getByPlaceholder('请输入共享密码').fill(TEST_PASSWORD)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await page.getByRole('button', { name: '跨书学习', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '跨书学习' })
    await dialog.getByRole('button', { name: '多书对比', exact: true }).click()
    for (const name of names) await dialog.getByRole('checkbox', { name, exact: true }).check()
    await dialog.getByLabel('对比主题').fill('科举')
    const submit = dialog.getByRole('button', { name: '查看或生成对比' })
    await submit.click()
    await expect(dialog.getByTestId('study-estimate')).toBeVisible()
    expect(modelCalls).toBe(0)
    await dialog.getByRole('button', { name: '确认生成' }).click()
    const table = dialog.getByRole('table')
    await expect(table.getByRole('columnheader')).toHaveCount(7)
    await expect(table.locator('caption')).toContainText('1 处观点未能核对出处')
    await expect(table).toContainText('检索未命中')
    await expect(table).toContainText('未找到依据')
    await expect(table).not.toContainText('无依据主张')
    expect(cloud?.[0]).toBe(0x1f)
    const layout = await table.evaluate((node) => {
      const scroll = node.parentElement!
      const dialog = node.closest('[role=dialog]') as HTMLElement
      scroll.scrollLeft = 70
      return { viewport: window.innerWidth, pageWidth: document.documentElement.scrollWidth, dialogWidth: dialog.scrollWidth,
        dialogClient: dialog.clientWidth, columns: getComputedStyle(dialog).gridTemplateColumns.split(' ').length,
        scrollWidth: scroll.scrollWidth, scrollClient: scroll.clientWidth, scrollLeft: scroll.scrollLeft }
    })
    expect(layout.viewport).toBe(390)
    expect(layout.pageWidth).toBe(390)
    expect(layout.columns).toBe(1)
    expect(layout.dialogWidth).toBe(layout.dialogClient)
    expect(layout.scrollWidth).toBeGreaterThan(layout.scrollClient)
    expect(layout.scrollLeft).toBeGreaterThan(0)
    await testInfo.attach('390px 布局测量', { contentType: 'application/json', body: JSON.stringify(layout) })
    await submit.click()
    await expect(dialog.getByText('来自缓存，未产生费用')).toBeVisible()
    expect(modelCalls).toBe(1)
    await dialog.getByRole('button', { name: `【${names[0]} · ${sourceTitle}】` }).click()
    await expect(dialog).toBeHidden()
    const destination = page.locator('#chapter-summary-cloud-1').getByRole('button', { name: sourceTitle, exact: true })
    await expect(destination).toBeInViewport()
    await expect(destination).toHaveAttribute('aria-expanded', 'true')
    expect(modelCalls).toBe(1)
    expect(sourceDownloads).toEqual([])
    const databases = await page.evaluate(async () => (await indexedDB.databases()).map(({ name }) => name))
    expect(databases).not.toContain('juhua-text-index')
  } finally {
    await context.close()
    await server.close()
    expect(external).toEqual([])
    expect(appErrors).toEqual([])
  }
})
