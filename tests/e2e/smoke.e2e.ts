import axe from 'axe-core'
import { expect, test as base, type Locator, type Page } from '@playwright/test'
import { installAiStub, summaries } from './aiStub'
import { chapters, makeEpub } from './fixtures/makeEpub'
import { startSmokeServer, TEST_PASSWORD } from './server'

const test = base.extend<{ origin: string; epub: string; aiStub: Awaited<ReturnType<typeof installAiStub>> }>({
  // Playwright 从解构参数推断夹具依赖，这两个夹具没有依赖。
  // eslint-disable-next-line no-empty-pattern
  origin: async ({}, provide) => {
    const server = await startSmokeServer()
    try {
      await provide(server.origin)
    } finally {
      await server.close()
    }
  },
  // eslint-disable-next-line no-empty-pattern
  epub: async ({}, provide) => {
    const book = await makeEpub()
    try {
      await provide(book.file)
    } finally {
      await book.dispose()
    }
  },
  aiStub: async ({ context }, provide) => {
    const stub = await installAiStub(context)
    await provide(stub)
    await context.close()
    expect.soft(stub.external, '浏览器不得向本机以外发送请求').toEqual([])
    expect(stub.unexpected, '每个模型请求都应匹配固定响应').toEqual([])
  },
})

const cardSelector = '[id^="chapter-summary-"]'
const chapterCard = (cards: Locator, index: number) => cards.filter({
  has: cards.page().getByRole('button', { name: chapters[index].title, exact: true }),
})

async function expectFirstChapterHighlight(cards: Locator) {
  const marks = chapterCard(cards, 0).locator('.note-mark')
  // 实体链接可能把同一条笔记拆成多个 mark。
  await expect.poll(async () => (await marks.allTextContents()).join('')).toBe(summaries[0])
}

async function startProcessing(page: Page, epub: string) {
  const mode = page.getByRole('radio', { name: /^文字总结模式/ })
  await mode.click()
  await expect(mode).toBeChecked()
  await page.locator('input#file').setInputFiles(epub)
  await page.getByRole('radio', { name: '全选所有章节' }).click()
  await expect(page.getByText('已选择 3 章', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: '开始处理', exact: true }).click()
  // 窄屏通知会在启动按钮的位置出现，指针留在那里会暂停通知消退。
  await page.mouse.move(0, 0)
}

async function processAllChapters(page: Page, epub: string) {
  await startProcessing(page, epub)
  const cards = page.locator(cardSelector)
  await expect(cards).toHaveCount(3)
  for (const [index, summary] of summaries.entries()) {
    const card = chapterCard(cards, index)
    const collapsed = card.getByRole('button', { name: chapters[index].title, exact: true, expanded: false })
    await expect(card.getByRole('button', { name: chapters[index].title, exact: true })).toBeVisible()
    if (await collapsed.isVisible()) await collapsed.press('Enter')
    await expect(card.locator('p').filter({ hasText: summary })).toBeVisible()
  }
  await expect(page.getByRole('button', { name: '中止', exact: true })).toBeHidden()
  return cards
}

async function selectText(paragraph: Locator) {
  // 滚到容器居中并等两帧让异步 scroll 事件落定，避免迟到的 scroll 事件清掉刚弹出的划线工具条。
  await paragraph.evaluate(async (element) => {
    element.scrollIntoView({ block: 'center', inline: 'nearest' })
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })
}

async function login(page: Page, origin: string) {
  await page.goto(origin)
  await page.getByPlaceholder('请输入共享密码').fill(TEST_PASSWORD)
  await page.getByRole('button', { name: '登录', exact: true }).click()
}

for (const status of [404, 401]) {
  test(status === 404 ? '单章 404 时其余总结可读' : '全部 401 时仍可查看失败章和设置', async ({ page, origin, epub, aiStub }) => {
    for (const index of status === 404 ? [1] : [0, 1, 2]) {
      aiStub.failures.set(index, { status, message: `模型错误 ${status}` })
    }
    await login(page, origin)
    await startProcessing(page, epub)
    const boundary = page.getByText('页面发生错误', { exact: true })
    const bar = page.getByTestId('regen-failed-bar')
    await expect(bar.or(boundary).first()).toBeVisible()
    await expect(boundary).toHaveCount(0)
    await expect(bar).toContainText(`有 ${aiStub.failures.size} 章失败`)
    await expect(bar).toContainText(status === 401 ? '服务商拒绝了密钥' : '请求失败，原因未明')
    if (status === 401) {
      await expect(bar.getByRole('button', { name: '检查服务商设置' })).toBeVisible()
      expect(aiStub.calls.overall + aiStub.calls.connections + aiStub.calls.charts).toBe(0)
    }
    const cards = page.locator(cardSelector)
    await expect(cards).toHaveCount(3)
    for (const [i, summary] of summaries.entries()) {
      const card = chapterCard(cards, i)
      const title = card.getByRole('button', { name: chapters[i].title, exact: true })
      await expect(title).toBeVisible()
      if (await title.getAttribute('aria-expanded') === 'false') await title.press('Enter')
      await expect(card).toContainText(aiStub.failures.has(i) ? String(status) : summary)
    }
    expect(aiStub.calls.chapter).toBe(3)
    await expect(boundary).toHaveCount(0)
    await page.getByRole('tab', { name: '设置', exact: true }).click()
    await expect(page.getByRole('button', { name: '配置', exact: true })).toBeVisible()
  })
}

test.describe('手机选区', () => {
  test.use({ hasTouch: true })
  for (const [action, tab] of [['批注', '笔记'], ['问 AI', '问书']]) {
    test(`${action} 打开${tab}，关闭后保留滚动位置`, async ({ page, origin, epub, aiStub }) => {
      test.skip(page.viewportSize()?.width !== 390, '仅验证手机布局')
      await login(page, origin)
      const cards = await processAllChapters(page, epub)
      await expect(page.locator('[data-sonner-toast], [data-compact-toast]')).toHaveCount(0, { timeout: 15000 })
      const before = { ...aiStub.calls }
      const main = page.locator('main[data-click-delegate="workspace-body"]')
      await selectText(chapterCard(cards, 1).locator('p').filter({ hasText: summaries[1] }))
      const top = await main.evaluate((el) => el.scrollTop)
      expect(top).toBeGreaterThan(0)
      await page.getByRole('toolbar', { name: '划线与批注' }).getByRole('button', { name: action, exact: true }).tap()
      const drawer = page.getByRole('dialog', { name: '对照', exact: true })
      await expect(drawer).toBeVisible()
      const panel = drawer.getByRole('tabpanel', { name: tab, exact: true })
      await expect(panel).toBeVisible()
      await expect(panel.getByRole('textbox')).toBeEditable()
      await expect(panel).toContainText(summaries[1])
      await page.keyboard.press('Escape')
      await expect(drawer).toBeHidden()
      expect(await main.evaluate((el) => el.scrollTop)).toBe(top)
      expect(aiStub.calls).toEqual(before)
    })
  }
})

async function openNotes(page: Page, narrow: boolean) {
  if (narrow) {
    await page.getByRole('button', { name: '对照', exact: true }).click()
    await expect(page.getByRole('dialog', { name: '对照', exact: true })).toBeVisible()
  }
  const dock = page.locator('[data-slot="dock-list"]').filter({ visible: true })
  const notesTab = dock.getByRole('tab', { name: '笔记', exact: true })
  const more = dock.getByRole('button', { name: '更多', exact: true })
  await expect(notesTab.or(more).first()).toBeVisible()
  if (await notesTab.isVisible()) {
    await notesTab.click()
  } else {
    await more.click()
    await page.getByRole('menuitem', { name: '笔记', exact: true }).click()
  }
  return page.getByRole('tabpanel', { name: '笔记', exact: true })
}

test('登录、处理 EPUB、查阅原文，划线与缓存跨刷新保留', async ({ page, origin, epub, aiStub }, testInfo) => {
  const narrow = page.viewportSize()?.width === 390
  // 此用例验证已授权的自动补齐与缓存复用。未授权路径由质检用例覆盖。
  await page.addInitScript(() => localStorage.setItem('juhua.study.auto', 'on'))
  const stateResponse = () => page.waitForResponse((response) => new URL(response.url()).pathname === '/api/state' && response.request().method() === 'GET')

  await test.step('登录并加载共享状态', async () => {
    const initialPage = await page.goto(origin)
    expect(await initialPage?.headerValue('content-security-policy')).toContain("script-src 'self'")
    const password = page.getByPlaceholder('请输入共享密码')
    const loginButton = page.getByRole('button', { name: '登录', exact: true })
    await expect(password).toBeVisible()
    await expect(loginButton).toBeDisabled()
    await password.fill(TEST_PASSWORD)
    const login = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/auth/login')
    const state = stateResponse()
    await loginButton.click()
    const session = await login
    expect(session.status()).toBe(200)
    expect(await session.headerValue('set-cookie')).toMatch(/; Secure\b/)
    expect((await state).status()).toBe(200)
    expect(await page.context().cookies(origin)).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'fr_session', httpOnly: true, secure: true }),
    ]))
  })

  const cards = await test.step('上传 EPUB 并处理全部章节', () => processAllChapters(page, epub))
  await expect.poll(() => aiStub.calls).toEqual({ chapter: 3, connections: 1, overall: 1, charts: 1, toc: 0, study: 1, quiz: 1 })
  const firstRun = { ...aiStub.calls }

  await test.step('打开第二章原文，在第一章总结上划线', async () => {
    await chapterCard(cards, 1).getByRole('button', { name: '阅读原文' }).click()
    await expect(page.getByText(chapters[1].marker, { exact: true })).toBeVisible()
    if (narrow) {
      const source = page.getByRole('dialog')
      await expect(source.getByText(chapters[1].marker, { exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(source).toBeHidden()
    }
    const chapter = chapterCard(cards, 0)
    await selectText(chapter.locator('p').filter({ hasText: summaries[0] }))
    await page.getByRole('toolbar', { name: '划线与批注' }).getByRole('button', { name: '划线', exact: true }).click()
    await expectFirstChapterHighlight(cards)
  })

  await test.step('刷新、重新打开结果，核对划线、笔记和模型请求', async () => {
    const state = stateResponse()
    await page.reload()
    expect((await state).status()).toBe(200)
    await processAllChapters(page, epub)
    await expectFirstChapterHighlight(cards)
    const notes = await openNotes(page, narrow)
    await expect(notes.getByText('共 1 条', { exact: true })).toBeVisible()
    await expect(notes.getByText(summaries[0], { exact: true })).toBeVisible()
    await testInfo.attach('模型调用计数', { body: JSON.stringify({ firstRun, afterReload: aiStub.calls }), contentType: 'application/json' })
    // 守住整条路径（章节、书级关联/综述/图表、速读、自测）在刷新重开后均无重复模型调用。
    expect(aiStub.calls).toEqual(firstRun)
    if (narrow) await page.keyboard.press('Escape')
  })

  if (narrow) {
    await test.step('检查 390px 结果页与设置弹窗', async () => {
      await expect.poll(() => page.evaluate(() => {
        const root = document.scrollingElement!
        return root.scrollWidth - root.clientWidth
      })).toBe(0)
      await page.getByRole('tab', { name: '设置', exact: true }).click()
      const configButton = page.getByRole('button', { name: '配置', exact: true })
      await configButton.focus()
      await page.keyboard.press('Enter')
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      await expect.poll(() => dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true)
      await expect.poll(() => dialog.evaluate((element) => ({
        overflow: element.scrollWidth - element.clientWidth,
        outside: [...element.querySelectorAll('*')]
          .filter((child) => child.getBoundingClientRect().right > 390)
          .map((child) => child.tagName),
      }))).toEqual({ overflow: 0, outside: [] })
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await expect(configButton).toBeFocused()
    })
  }
})

async function checkAccessibility(page: Page) {
  // CSP 禁止插入内联 script，直接在页面执行 axe 的浏览器发行包。
  await page.evaluate(axe.source)
  const issues = await page.evaluate(async () => {
    const api = (window as unknown as { axe: typeof axe }).axe
    const report = await api.run(document, { rules: { 'label-content-name-mismatch': { enabled: true } } })
    return report.violations
      .filter(v => v.impact === 'critical' || v.impact === 'serious' || v.id === 'label-content-name-mismatch')
      .map(v => ({ rule: v.id, nodes: v.nodes.map(n => ({ target: n.target, reason: n.failureSummary })) }))
  })
  expect.soft(issues).toEqual([])
}

async function checkTargets(buttons: Locator) {
  await expect(buttons.first()).toBeVisible()
  const small = await buttons.evaluateAll(items => items.flatMap(item => {
    const { width, height } = item.getBoundingClientRect()
    return width >= 40 && height >= 40 ? [] : [{ name: item.getAttribute('aria-label') || item.textContent, width, height }]
  }))
  expect(small).toEqual([])
}

test('键盘打开本机质检与论证分析，预览不触发生成', async ({ page, origin, epub, aiStub }) => {
  await login(page, origin)
  await processAllChapters(page, epub)
  const tools = page.getByRole('button', { name: '论证与质检' })
  await expect(tools).toBeVisible()
  expect(aiStub.calls.study + aiStub.calls.quiz).toBe(0)
  const before = { ...aiStub.calls }
  await tools.press('Enter')
  const dialog = page.getByRole('dialog', { name: '论证与质检' })
  await expect(dialog.getByTestId('quality-panel')).toBeVisible()
  const fits = () => dialog.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)
  expect(await fits()).toBe(true)
  await dialog.getByRole('tab', { name: '本机质检' }).press('ArrowRight')
  await expect(dialog).toContainText('仅分析已有章节总结')
  expect(await fits()).toBe(true)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(tools).toBeFocused()
  expect(aiStub.calls).toEqual(before)
})

test.describe('工作台无障碍与操作', () => {
  test.use({ hasTouch: true })
  test('配置及结果页 axe，搜索跳转、导出、选区与触控尺寸', async ({ page, origin, epub, aiStub }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await login(page, origin)
    await expect(page.getByRole('radio', { name: /^文字总结模式/ })).toBeVisible()
    await expect(page.getByRole('main')).toHaveCount(1)
    await checkAccessibility(page)
    const cards = await processAllChapters(page, epub)
    await expect(page.locator('[data-sonner-toast], [data-compact-toast]')).toHaveCount(0, { timeout: 20000 })
    await checkAccessibility(page)
    const actions = page.locator('[data-slot="result-actions"]').filter({ visible: true })
    const search = actions.getByRole('button', { name: '在书中搜索' })
    await expect(search).toHaveAttribute('title', /\//)
    await actions.getByRole('button', { name: '导出', exact: true }).tap()
    const menu = page.getByRole('menu')
    for (const format of ['Markdown', '学习包', 'Obsidian', 'WebDAV']) await expect(menu).toContainText(format)
    await page.keyboard.press('Escape')
    await search.tap()
    const dialog = page.getByRole('dialog', { name: '在书中搜索' })
    await checkTargets(dialog.locator('[data-slot="dialog-close"]'))
    await dialog.getByRole('textbox').fill('实地复测')
    await dialog.getByTestId('search-results').getByRole('button').first().tap()
    await expect(dialog).toBeHidden()
    // 直接检查命中段落的位置，再在这段正文上操作选区。
    const hitCard = chapterCard(cards, 2)
    const hitParagraph = hitCard.locator('p').filter({ hasText: summaries[2] })
    await expect(hitParagraph).toBeInViewport()
    expect(aiStub.calls.chapter).toBe(3)
    if (page.viewportSize()?.width !== 390) return
    await checkTargets(hitCard.locator('[data-slot="chapter-heading"] button:visible'))
    await selectText(hitParagraph)
    const toolbar = page.locator('[data-slot="selection-toolbar"]')
    await checkTargets(toolbar.getByRole('button'))
    await toolbar.getByTestId('selection-ask').tap()
    const drawer = page.getByRole('dialog', { name: '对照', exact: true })
    await checkTargets(drawer.locator('[data-slot="sheet-close"]'))
    await checkTargets(drawer.locator('[data-slot="dock-list"] button:visible'))
    await expect(drawer.getByRole('tab', { selected: true })).toContainText('问书')
    expect(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  })
})
