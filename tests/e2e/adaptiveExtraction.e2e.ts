import { expect, test } from '@playwright/test'
import { installAiStub } from './aiStub'
import { startSmokeServer, TEST_PASSWORD } from './server'

test('已选附录保留关键数据，键盘改档、保存和预览不发模型请求', async ({ page, context }) => {
  const server = await startSmokeServer({ processing: { processingMode: 'summary' } })
  const stub = await installAiStub(context)
  try {
    await page.goto(server.origin)
    await page.getByPlaceholder('请输入共享密码').fill(TEST_PASSWORD)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    const md = '# 第一章 案例\n' + '案例中的数据需要核实。'.repeat(35) +
      '\n# 附录 A\n' + '本次试验共 32 人，其中有 8 人完成。'.repeat(30)
    await page.locator('input#file').setInputFiles({ name: '样本.md', mimeType: 'text/markdown', buffer: Buffer.from(md) })
    const list = page.locator('#chapter-list')
    await expect(list.getByRole('checkbox')).toHaveCount(2)
    for (const box of await list.getByRole('checkbox').all()) if (!await box.isChecked()) await box.click()
    const toggle = page.locator('summary').filter({ hasText: '章节提炼深度' })
    await toggle.press('Enter')
    const panel = toggle.locator('../..')
    const depth = page.getByLabel('提炼深度 附录 A', { exact: true })
    await expect(depth).toHaveValue('standard')
    await expect(panel).toContainText('附录可能含关键数据')
    await depth.press('ArrowDown')
    await expect(depth).toHaveValue('deep')
    await page.getByRole('button', { name: '采用本机建议' }).press('Enter')
    await expect(depth).toHaveValue('deep')
    await page.getByLabel('本书方案名').fill('核对附录')
    await page.getByRole('button', { name: '保存方案' }).press('Enter')
    await expect(panel).toContainText('方案已保存到本机')
    await page.getByRole('button', { name: '恢复标准' }).press('Enter')
    await expect(depth).toHaveValue('standard')
    await page.getByLabel('载入方案预览').selectOption({ label: '核对附录' })
    await expect(depth).toHaveValue('deep')
    await expect(panel).toContainText('标准档 → 当前方案')
    await expect(panel).toContainText('未命中 → 未命中')
    await expect(list.getByRole('checkbox', { checked: true })).toHaveCount(2)
    await expect(page.getByTestId('run-estimate')).toContainText('2 章')
    expect(await panel.evaluate(node => node.clientWidth === node.scrollWidth &&
      Array.from(node.querySelectorAll('*')).every(c => c.getBoundingClientRect().right <= innerWidth + 0.5))).toBe(true)
    await toggle.press('Enter')
    await expect(panel).toContainText('附录 A · 精读')
  } finally {
    await context.close()
    await server.close()
    expect(stub.external).toEqual([])
    expect(stub.unexpected).toEqual([])
    expect(Object.values(stub.calls).every(n => n === 0)).toBe(true)
  }
})
