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

async function processAllChapters(page: Page, epub: string) {
  const mode = page.getByRole('radio', { name: /^文字总结模式/ })
  await mode.click()
  await expect(mode).toBeChecked()
  await page.locator('input#file').setInputFiles(epub)
  await page.getByRole('radio', { name: '全选所有章节' }).click()
  await expect(page.getByText('已选择 3 章', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: '开始处理', exact: true }).click()
  // 窄屏通知会在启动按钮的位置出现，指针留在那里会暂停通知消退。
  await page.mouse.move(0, 0)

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
