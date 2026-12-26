import { expect, test as base, type Locator } from '@playwright/test'
import { installAiStub, summaries } from './aiStub'
import { davConfig, installImportDav } from './fixtures/importReuse'
import { chapters, makeEpub } from './fixtures/makeEpub'
import { startSmokeServer, TEST_PASSWORD } from './server'

const test = base.extend<{ cloud: boolean; site: Awaited<ReturnType<typeof installAiStub>> }>({
  cloud: false,
  site: async ({ page, context, cloud }, provide) => {
    const server = await startSmokeServer({
      webdav: cloud ? davConfig : undefined,
      processing: { processingMode: 'summary', enableNotification: false },
    })
    try {
      const ai = await installAiStub(context)
      if (cloud) {
        const dav = await installImportDav(page, server.origin)
        for (const ext of ['md', 'txt']) {
          dav.files.set('/books/观测手记.' + ext, Buffer.from('# 观测手记\n' + '记录港口潮位。'.repeat(80)))
        }
      }
      await page.addInitScript(() => localStorage.setItem('juhua.study.auto', 'off'))
      await page.goto(server.origin)
      await page.getByPlaceholder('请输入共享密码').fill(TEST_PASSWORD)
      await page.getByRole('button', { name: '登录', exact: true }).click()
      await provide(ai)
      expect(ai.external).toEqual([])
      expect(ai.unexpected).toEqual([])
    } finally {
      await context.close()
      await server.close()
    }
  },
})

test.beforeEach(({ page }) => test.skip(page.viewportSize()?.width !== 390, '窄屏验收'))

async function fits(node: Locator) {
  await expect(node).toBeVisible()
  await expect.poll(() => node.evaluate(el => {
    const rect = el.getBoundingClientRect()
    return { overflow: el.scrollWidth - el.clientWidth, outside: rect.left < -0.5 || rect.right > innerWidth + 0.5 }
  })).toEqual({ overflow: 0, outside: false })
}

test.describe('书库与批量', () => {
  test.use({ cloud: true })

  test('书单、书籍详情及标签编辑在窄屏内可操作', async ({ page, site }) => {
    await page.getByRole('tab', { name: '书库', exact: true }).click()
    await page.getByRole('button', { name: '刷新书库', exact: true }).click()
    const shelf = page.getByRole('region', { name: '我的书库' })
    await shelf.getByRole('button', { name: /查看详情：观测手记/ }).first().click()
    const dialog = page.getByRole('dialog')
    const tag = dialog.getByPlaceholder('添加标签…')
    await tag.fill('海岸观测记录')
    await tag.press('Enter')
    await expect(dialog.getByText('海岸观测记录', { exact: true })).toBeVisible()
    await fits(dialog)
    await page.keyboard.press('Escape')
    await shelf.getByRole('button', { name: '管理标签' }).click()
    await dialog.getByRole('button', { name: '重命名' }).click()
    await expect(dialog).toHaveClass(/grid-cols-1/)
    await fits(dialog)
    await dialog.getByRole('textbox').fill('沿海观测')
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(dialog.getByText('沿海观测', { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await shelf.getByRole('button', { name: '新建书单' }).click()
    await shelf.getByPlaceholder('书单名称').fill('本月阅读')
    await shelf.getByPlaceholder('书单名称').press('Enter')
    await expect(shelf.getByRole('button', { name: '删除书单' })).toBeVisible()
    await fits(shelf)
    await fits(page.locator('html'))
    expect(site.calls.chapter).toBe(0)
  })

  test('同名纯文本提示与本轮费用粗估不撑出批量对话框', async ({ page, site }) => {
    await page.getByRole('tab', { name: '设置', exact: true }).click()
    await page.getByRole('button', { name: '批量处理', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('观测手记.md', { exact: true })).toBeVisible()
    await expect(dialog.getByText('观测手记.txt', { exact: true })).toBeVisible()
    await dialog.locator('#select-all').click()
    await expect(dialog).toContainText('主干名相同')
    await expect(dialog).toContainText('粗估约')
    await dialog.getByPlaceholder('不设上限').fill('5')
    await fits(dialog)
    expect(site.calls.chapter).toBe(0)
  })
})

test('已产生用量的面板、导出菜单、单章确认与新旧版对比适应窄屏', async ({ page, site }) => {
  const epub = await makeEpub()
  try {
    await page.locator('input#file').setInputFiles(epub.file)
    await page.getByRole('radio', { name: '全选所有章节' }).click()
    await page.getByRole('button', { name: '开始处理', exact: true }).click()
    await page.mouse.move(0, 0)
    const card = page.locator('[id^="chapter-summary-"]').first()
    await expect(card).toContainText(summaries[0])
    await expect(page.getByRole('button', { name: '中止', exact: true })).toBeHidden()
    await page.getByRole('button', { name: /^用量与费用/ }).click()
    const usage = page.getByRole('dialog', { name: '用量与费用' })
    for (const name of ['按书', '按模型', '按天']) {
      await usage.getByRole('tab', { name }).click()
      await expect(usage.getByTestId('usage-rows')).toBeVisible()
      await fits(usage)
    }
    await page.keyboard.press('Escape')
    const actions = page.locator('[data-slot="result-actions"]').filter({ visible: true })
    await fits(actions)
    await actions.getByRole('button', { name: '导出', exact: true }).click()
    await expect(page.getByRole('menuitem', { name: /Obsidian/ })).toBeVisible()
    await fits(page.getByRole('menu'))
    await page.keyboard.press('Escape')
    await card.getByRole('button', { name: '重新生成本章' }).click()
    const dialog = page.getByTestId('regen-dialog')
    await fits(dialog)
    // 固定桩两次生成逐字相同，不会保留上一版。仅本次重做返回不同正文。
    const revised = '新版观测日志要标记交接时间。'
    const meta = { oneLine: revised, takeaways: ['记录', '核对', '交接'], entities: [], terms: [] }
    const content = revised + '\n\n' + chapters[0].body + '\n\n' + chapters[1].body + '\n\n<!--juhua:meta-->\n' + JSON.stringify(meta)
    await page.route(url => url.origin === new URL(page.url()).origin && url.pathname === '/api/ai', route =>
      route.fulfill({ json: { choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] } }),
    { times: 1 })
    await dialog.getByRole('button', { name: '确认并生成' }).click()
    await expect(card).toContainText(revised)
    await card.getByRole('button', { name: '对比上一版' }).click()
    await expect(dialog.locator('section')).toHaveText([new RegExp(revised), new RegExp(summaries[0])])
    await expect(dialog).toHaveClass(/grid-cols-1/)
    await fits(dialog)
    expect(site.calls.chapter).toBe(3)
  } finally {
    await epub.dispose()
  }
})
