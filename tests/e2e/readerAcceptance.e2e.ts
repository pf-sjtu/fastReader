import { verifiedDav } from './fixtures/verifiedDav'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, test as base, type Locator, type Page } from '@playwright/test'
import { makePdf, PAGE1_LINES } from '../fixtures/source-reader/make-pdf.mjs'
import JSZip from 'jszip'
import { chapters, makeEpub } from './fixtures/makeEpub'
import { startSmokeServer, TEST_PASSWORD } from './server'

const title = '灯塔观测手记'
const cfg = {
  enabled: true, serverUrl: 'https://dav.invalid', username: 'reader-390',
  password: { hasSecret: true }, syncPath: '/fixture', browsePath: '/books',
}
const first = chapters[0]

async function withLinks() {
  const book = await makeEpub()
  try {
    const zip = await JSZip.loadAsync(await readFile(book.file))
    const path = first.id + '.xhtml'
    const xml = await zip.file(path)!.async('text')
    zip.file(path, xml.replace('</body>', `
      <p><a href="#n1" role="doc-noteref">脚注一</a> <a href="#target">定位本章</a>
      <a href="tide.xhtml">转到潮位</a> <a href="https://reader.invalid/example">示例外链</a></p>
      <p id="target">锚点落在此处。</p><aside role="doc-footnote" id="n1"><p>铜铃是塔内信号。</p></aside></body>`))
    return await zip.generateAsync({ type: 'nodebuffer' })
  } finally {
    await book.dispose()
  }
}

async function seedBook(page: Page, ext: string, size: number) {
  const scope = [cfg.serverUrl, cfg.username, cfg.syncPath, cfg.browsePath].join('|')
  await page.evaluate(async ({ scope, title, path, size }) => {
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('juhua-library')
      req.onupgradeneeded = () => req.result.createObjectStore('index')
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const db = req.result
        const tx = db.transaction('index', 'readwrite')
        const entry = {
          path, title, size, status: 'done', summaryFile: title + '-完整摘要.md',
          mtime: '', stale: false, missingScans: 0, updatedAt: Date.now(),
        }
        tx.objectStore('index').put({ schemaVersion: 1, updatedAt: Date.now(), entries: { [path]: entry } }, scope)
        tx.onerror = () => { db.close(); reject(tx.error) }
        tx.oncomplete = () => { db.close(); resolve() }
      }
    })
  }, { scope, title, path: cfg.browsePath + '/' + title + '.' + ext, size })
}

const test = base.extend<{ reader: Locator; kind: 'epub' | 'pdf' | 'missing'; writable: boolean }>({
  kind: 'epub',
  writable: false,
  reader: async ({ page, context, kind, writable }, provide) => {
    const server = await startSmokeServer({ webdav: cfg, processing: { processingMode: 'summary' } })
    const ext = kind === 'pdf' ? 'pdf' : 'epub'
    const bytes = kind === 'pdf' ? Buffer.from(makePdf(2)) : await withLinks()
    const items = kind === 'pdf' ? [{ title: '第 1 部分 (第1-2页)', body: first.body }] : chapters
    const digest = createHash('sha256').update(bytes).digest('hex')
    const header = `<!--\nsource: sha256-${digest}\nfileName: ${title}.${ext}\nmodel: e2e-model\n-->\n`
    const writes = new Map<string, string>()
    let validated = false
    const summary = (writable ? header : '') + '# ' + title + '\n\n## 章节摘要\n\n' + items.map(c => '### ' + c.title + '\n\n' + c.body).join('\n\n')
    const unexpected: string[] = []
    await context.route('**/*', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin !== server.origin || url.pathname === '/api/ai') {
        unexpected.push(url.origin + url.pathname)
        return route.abort()
      }
      if (url.pathname.replace(/\/$/, '') !== '/api/dav') return route.continue()
      const path = decodeURIComponent(request.headers()['x-webdav-path'] ?? url.searchParams.get('path') ?? '')
      if (request.method() === 'PROPFIND') {
        const href = encodeURI(path.replace(/\/$/, ''))
        const file = path.startsWith('/books') ? title + '.' + ext : title + '-完整摘要.md'
        const body = `<d:multistatus xmlns:d="DAV:"><d:response><d:href>${href}/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response><d:response><d:href>${href}/${encodeURI(file)}</d:href><d:propstat><d:prop><d:getcontentlength>${bytes.length}</d:getcontentlength></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`
        return route.fulfill({ status: 207, contentType: 'application/xml', body })
      }
      if (path.endsWith('/' + title + '.' + ext)) {
        if (kind === 'missing') return route.fulfill({ status: 404 })
        return route.fulfill({ contentType: kind === 'pdf' ? 'application/pdf' : 'application/epub+zip', body: bytes })
      }
      const md = path.endsWith('/' + title + '-完整摘要.md')
      if (writable && request.method() === 'PUT') {
        if (md) validated = request.headers()['if-match'] === '"v1"' && !!request.postData()?.includes('首段观测记录')
        writes.set(path, request.postData() ?? '')
        return route.fulfill({ status: 204, headers: { etag: '"v2"' } })
      }
      if (writes.has(path)) return route.fulfill({ headers: { etag: '"v2"' }, body: writes.get(path) })
      if (md) return route.fulfill({
        headers: writable ? { etag: '"v1"' } : {}, contentType: 'text/markdown; charset=utf-8', body: summary,
      })
      return route.fulfill({ status: 404 })
    })
    try {
      if (writable) await verifiedDav(page, cfg.username, [cfg.syncPath])
      await page.addInitScript(() => localStorage.setItem('juhua.study.auto', 'off'))
      await page.goto(server.origin)
      await seedBook(page, ext, bytes.length)
      await page.getByPlaceholder('请输入共享密码').fill(TEST_PASSWORD)
      await page.getByRole('button', { name: '登录', exact: true }).click()
      await page.getByRole('button', { name: new RegExp(title) }).first().click()
      const card = page.locator('[id^="chapter-summary-"]').first()
      await expect(card).toContainText(first.body)
      await provide(card)
      if (writable) expect(validated, '带版本条件提交新正文').toBe(true)
    } finally {
      await context.close()
      await server.close()
      expect(unexpected).toEqual([])
    }
  },
})

test.beforeEach(({ page }) => test.skip(page.viewportSize()?.width !== 390, '窄屏验收'))

async function fits(node: Locator) {
  await expect(node).toBeVisible()
  const box = await node.evaluate(el => {
    const rects = [el, ...el.querySelectorAll('*')].map(n => n.getBoundingClientRect()).filter(r => r.width)
    return { left: Math.min(...rects.map(r => r.left)), right: Math.max(...rects.map(r => r.right)), overflow: el.scrollWidth - el.clientWidth }
  })
  expect(box.left).toBeGreaterThanOrEqual(-0.5)
  expect(box.right).toBeLessThanOrEqual(390.5)
  expect(box.overflow).toBe(0)
}

async function select(node: Locator) {
  await node.evaluate(async el => {
    el.scrollIntoView({ block: 'center' })
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const range = document.createRange()
    range.selectNodeContents(el)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, composed: true }))
  })
  const toolbar = node.page().getByRole('toolbar', { name: '划线与批注' })
  await fits(toolbar)
  return toolbar
}

test('书库已读书补原文、EPUB 选区与问书附带区', async ({ page, reader }) => {
  await reader.getByRole('button', { name: '阅读原文' }).click()
  const para = page.getByText(first.marker, { exact: true })
  await expect(para).toBeVisible()
  const toolbar = await select(para)
  const probe = await para.evaluate(el => {
    const root = el.getRootNode() as ShadowRoot & { getSelection?: () => Selection | null }
    const doc = document.getSelection() as Selection & {
      getComposedRanges?: (options: { shadowRoots: ShadowRoot[] }) => StaticRange[]
    }
    const inside = (range?: AbstractRange) => !!range && root.contains(range.startContainer) && root.contains(range.endContainer)
    const direct = root.getSelection?.()
    return {
      shadow: direct?.rangeCount ? inside(direct.getRangeAt(0)) : null,
      composed: inside(doc.getComposedRanges?.({ shadowRoots: [root] })[0]),
      document: !!doc.rangeCount && inside(doc.getRangeAt(0)),
    }
  })
  expect(probe.shadow || probe.composed || probe.document).toBe(true)
  await test.info().attach('Shadow DOM 选区', { contentType: 'application/json', body: JSON.stringify(probe) })
  await toolbar.getByTestId('selection-explain').click()
  const attachment = page.getByTestId('ask-attachment')
  await expect(attachment).toContainText(first.marker)
  await expect(attachment).toContainText('原文')
  await fits(attachment)
})

test('EPUB 取消选区隐藏工具条，手柄调整后只附带新选区', async ({ page, reader }) => {
  await reader.getByRole('button', { name: '阅读原文' }).click()
  const para = page.getByText(first.marker, { exact: true })
  const toolbar = await select(para)
  await page.evaluate(() => document.getSelection()!.removeAllRanges())
  await expect(toolbar).toBeHidden()
  // 不派发 mouseup 或 touchend，依靠浏览器自己的 selectionchange。
  const adjust = (start: number, end: number) => para.evaluate((el, [a, b]) => {
    document.getSelection()!.setBaseAndExtent(el.firstChild!, a, el.firstChild!, b)
  }, [start, end])
  await adjust(0, 4)
  await fits(toolbar)
  const previous = await toolbar.elementHandle()
  await adjust(3, 11)
  await previous!.waitForElementState('hidden')
  await fits(toolbar)
  await toolbar.getByTestId('selection-ask').click()
  const attachment = page.getByTestId('ask-attachment')
  await expect(attachment).toContainText(first.marker.slice(3, 11))
  await expect(attachment).not.toContainText(first.marker.slice(0, 4))
})

test('搜索对话框、溯源按钮和总结选区均在视口内', async ({ page, reader }) => {
  const trace = reader.locator('[data-trace-link]').first()
  await fits(trace)
  expect(await trace.evaluate(link => {
    const rect = link.getBoundingClientRect()
    const text = document.createRange()
    text.selectNodeContents(link.parentElement!)
    text.setEndBefore(link)
    return [...text.getClientRects()].every(r =>
      r.right <= rect.left + 0.5 || r.left >= rect.right || r.bottom <= rect.top || r.top >= rect.bottom)
  })).toBe(true)
  await page.keyboard.press('/')
  const dialog = page.getByRole('dialog', { name: '在书中搜索' })
  await dialog.getByRole('textbox').fill('值守员')
  await expect(dialog).toContainText(first.title)
  await fits(dialog)
  await page.keyboard.press('Escape')
  const toolbar = await select(reader.locator('p').filter({ hasText: first.body }))
  await toolbar.getByTestId('selection-ask').click()
  await expect(page.getByTestId('ask-attachment')).toContainText(first.body)
  await fits(page.getByTestId('ask-attachment'))
})

test('EPUB 脚注、锚点、跨章返回与外链均保留当前阅读页', async ({ page, reader, context }) => {
  await reader.getByRole('button', { name: '阅读原文' }).click()
  const panel = page.getByRole('dialog').first()
  // 原文可能仍在后台加载，等抽屉写入历史后再记录链接点击引发的导航。
  await expect(panel.getByText('脚注一', { exact: true })).toBeVisible()
  const original = page.url()
  const navigations: string[] = []
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations.push(frame.url()) })
  await panel.getByText('脚注一', { exact: true }).click()
  const popover = page.locator('[data-footnote-popover]')
  await expect(popover.getByText('铜铃是塔内信号。', { exact: true })).toBeVisible()
  await fits(popover)
  await panel.getByText('脚注一', { exact: true }).click()
  await expect(popover).toBeHidden()
  await panel.getByText('定位本章', { exact: true }).click()
  const back = panel.getByRole('button', { name: /^返回（/ })
  await expect(back).toBeVisible()
  await panel.getByText('转到潮位', { exact: true }).click()
  const marker = panel.getByText(chapters[1].marker, { exact: true })
  await expect(marker).toBeVisible()
  await fits(back)
  expect((await back.boundingBox())!.y).toBeGreaterThan((await marker.boundingBox())!.y)
  await back.click()
  await expect(panel.getByText(first.marker, { exact: true })).toBeVisible()
  const external = 'https://reader.invalid/example'
  await context.route(external, route => route.fulfill({ contentType: 'text/plain', body: '本地应答' }))
  const opened = context.waitForEvent('page')
  await panel.getByText('示例外链', { exact: true }).click()
  const other = await opened
  await expect(other).toHaveURL(external)
  expect(await other.evaluate(() => window.opener === null)).toBe(true)
  await other.close()
  expect(page.url()).toBe(original)
  expect(navigations).toEqual([])
})

test('原文批注保留来源和完整引文', async ({ page, reader }) => {
  await reader.getByRole('button', { name: '阅读原文' }).click()
  const toolbar = await select(page.getByText(first.marker, { exact: true }))
  await toolbar.getByRole('button', { name: '批注' }).click()
  const notes = page.getByRole('tabpanel', { name: '笔记' })
  await expect(notes).toContainText(first.marker)
  await expect(notes.getByText('原文', { exact: true })).toBeVisible()
  await fits(notes)
})

// 在 fetch 边界逐块释放本地 SSE，应答节奏由断言控制，不依赖机器速度。
async function localStream(page: Page) {
  await page.evaluate(() => {
    const fetch = window.fetch
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.origin !== location.origin || url.pathname !== '/api/ai') return fetch(input, init)
      window.fetch = fetch
      if (!JSON.parse(String(init?.body)).stream) throw new Error('预期流式请求')
      const stream = new ReadableStream({
        start(controller) {
          const push = (data: string) => controller.enqueue(new TextEncoder().encode('data: ' + data + '\n\n'))
          window.addEventListener('reader-test-chunk', event => {
            const content = (event as CustomEvent).detail
            if (content === null) {
              push('[DONE]')
              controller.close()
            } else {
              push(JSON.stringify({ choices: [{ index: 0, delta: { content } }] }))
            }
          })
          push(JSON.stringify({ choices: [{ index: 0, delta: { content: '首段观测记录。' } }] }))
        },
      })
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    }
  })
  return (detail: string | null) => page.evaluate(detail => {
    window.dispatchEvent(new CustomEvent('reader-test-chunk', { detail }))
  }, detail)
}

async function aboveInput(item: Locator, input: Locator) {
  await fits(item)
  await expect(input).toBeInViewport({ ratio: 0.95 })
  const box = (await item.boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual((await input.boundingBox())!.y + 0.5)
}

test('问书预估、分块回答与原文引用在窄屏不遮挡输入框', async ({ page, reader }) => {
  await reader.getByRole('button', { name: '阅读原文' }).click()
  const toolbar = await select(page.getByText(first.marker, { exact: true }))
  await toolbar.getByTestId('selection-explain').click()
  const panel = page.getByRole('tabpanel', { name: '问书' })
  const input = panel.getByRole('textbox')
  await aboveInput(panel.getByTestId('study-estimate'), input)
  const push = await localStream(page)
  await input.press('Enter')
  const live = panel.getByTestId('ask-live-answer')
  await expect(live).toContainText('首段观测记录')
  await aboveInput(live, input)
  await push('连续观测有助于确认潮位。〔原1〕【第一章 灯塔】【第二章 潮位】【第三章 航图】')
  await expect(live).toContainText('连续观测')
  await aboveInput(live, input)
  await push(null)
  await expect(live).toBeHidden()
  await expect(panel.getByTestId('ask-source-cite')).toBeVisible()
  await expect(panel.locator('ol').getByRole('button', { name: first.title, exact: true }).first()).toBeVisible()
  await fits(panel.locator('ol'))
})

test.describe('PDF 原文', () => {
  test.use({ kind: 'pdf' })
  test('文字层划线与原字定位一致，翻到图形页后不留工具条', async ({ page, reader }) => {
    await reader.getByRole('button', { name: '阅读原文' }).click()
    const layer = page.locator('[data-pdf-text-layer]')
    const text = layer.getByText(PAGE1_LINES[0], { exact: true })
    await expect(text).toBeVisible()
    const toolbar = await select(text)
    const before = (await text.boundingBox())!
    await toolbar.getByRole('button', { name: '划线', exact: true }).click()
    const mark = layer.locator('.note-mark').first()
    await expect(mark).toHaveText(PAGE1_LINES[0])
    const after = (await mark.boundingBox())!
    expect(Math.abs(before.x - after.x)).toBeLessThan(2)
    expect(Math.abs(before.y - after.y)).toBeLessThan(3)
    expect(Math.abs(before.width - after.width)).toBeLessThan(2)
    await page.getByRole('button', { name: '下一页' }).first().click()
    await expect(layer).toHaveCount(0)
    await page.getByRole('dialog').first().locator('canvas').click()
    await expect(toolbar).toBeHidden()
  })
})

test.describe('原文不可用', () => {
  test.use({ kind: 'missing' })
  test('仅依据总结说明与输入框分开', async ({ page, reader }) => {
    const toolbar = await select(reader.locator('p').filter({ hasText: first.body }))
    await toolbar.getByTestId('selection-explain').click()
    const panel = page.getByRole('tabpanel', { name: '问书' })
    const input = panel.getByRole('textbox')
    const push = await localStream(page)
    await input.press('Enter')
    await expect(panel.getByTestId('ask-live-answer')).toBeVisible()
    await push(null)
    await expect(panel.getByTestId('ask-basis')).toContainText('仅依据总结')
    await aboveInput(panel.getByTestId('ask-basis'), input)
  })
})

for (const [writable, height] of [[false, 844], [false, 1100], [true, 844]] as const) {
  test.describe((writable ? '强 ETag ' : '无 ETag ') + height, () => {
    test.use({ writable })
    test('单章重生成预览与最终正文替换保持卡片顶部稳定', async ({ page, reader }) => {
      if (height !== 844) await page.setViewportSize({ width: 390, height })
      await expect(reader.locator('[data-trace-link]').first()).toBeVisible()
      await reader.getByRole('button', { name: '重新生成本章' }).click()
      const dialog = page.getByTestId('regen-dialog')
      const push = await localStream(page)
      await dialog.getByRole('button', { name: '确认并生成' }).click()
      const preview = reader.getByTestId('regen-preview')
      await expect(preview).toContainText('首段观测记录')
      await expect(dialog).toBeHidden()
      await expect(reader).toContainText(first.body)
      const y = (await reader.boundingBox())!.y
      const meta = { oneLine: first.marker, takeaways: ['复核', '交接', '值守'], entities: [], terms: [] }
      await push(first.body + '\n\n' + chapters[1].body + '\n\n<!--juhua:meta-->\n' + JSON.stringify(meta))
      await push(null)
      await expect(preview).toBeHidden()
      await expect(reader).toContainText('首段观测记录')
      const notice = page.getByTestId('regen-local-only')
      if (writable) await expect(notice).toHaveCount(0)
      else await expect(notice).toContainText('只保存在本机')
      expect(Math.abs((await reader.boundingBox())!.y - y)).toBeLessThanOrEqual(1)
    })
  })
}
