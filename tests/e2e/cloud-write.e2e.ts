import { verifiedDav } from './fixtures/verifiedDav'
import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { startSmokeServer, TEST_PASSWORD } from './server'
import { installAiStub } from './aiStub'
import { makeEpub } from './fixtures/makeEpub'

test('同源整书收到两次 412 都要重新确认，窄屏没有溢出，拒绝后零旁路写入', async ({ page, context }) => {
  const server = await startSmokeServer({
    webdav: {
      enabled: true, autoSync: true, serverUrl: 'https://dav.invalid',
      username: 'fixture', password: { hasSecret: true }, syncPath: '/fixture', browsePath: '/books'
    }, processing: { processingMode: 'summary' }
  })
  await verifiedDav(page, 'fixture', ['/fixture'])
  const epub = await makeEpub()
  const source = 'sha256-' + createHash('sha256').update(await readFile(epub.file)).digest('hex')
  const ai = await installAiStub(context)
  const puts: string[] = []
  const targets = new Set<string>()
  let version = 0
  await context.route(server.origin + '/api/dav/**', async route => {
    const req = route.request()
    const h = req.headers()
    const path = decodeURIComponent(h['x-webdav-path'] ?? '')
    if (req.method() === 'PROPFIND') return route.fulfill({
      status: 207, contentType: 'application/xml',
      body: '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/fixture/</d:href></d:response></d:multistatus>'
    })
    if (req.method() === 'PUT' && path.includes('完整摘要')) {
      puts.push(path)
      expect(req.postData()).toContain('source: ' + source)
      targets.add(h['x-webdav-target'])
      if (!version) expect(h['if-none-match']).toBe('*')
      else expect(h['if-match']).toBe('"' + version + '"')
      version++
      return route.fulfill({ status: 412 })
    }
    if (path.endsWith('完整摘要.md') && version > 0) {
      targets.add(h['x-webdav-target'])
      return route.fulfill({
        status: 200, headers: { etag: '"' + version + '"' },
        body: '<!--\nsource: ' + source + '\nmodel: ' + 'M'.repeat(160) + '\n-->\n# 书' + version
      })
    }
    return route.fulfill({ status: 404 })
  })
  try {
    await page.goto(server.origin)
    await page.getByPlaceholder('请输入共享密码').fill(TEST_PASSWORD)
    await page.getByRole('button', { name: '登录', exact: true }).click()
    const settings = page.getByRole('tablist', { name: '书库、设置与处理' }).getByRole('tab', { name: '设置', exact: true })
    await settings.click()
    await expect(settings).toHaveAttribute('aria-selected', 'true')
    await page.getByRole('radio', { name: /^文字总结模式/ }).click()
    await page.locator('input#file').setInputFiles(epub.file)
    await page.getByRole('radio', { name: '全选所有章节' }).click()
    await page.getByRole('button', { name: '开始处理', exact: true }).click()
    const dialog = page.getByRole('dialog').filter({ hasText: '云端已有同名摘要' })
    const reuse = page.getByRole('button', { name: /^沿用原提取/ })
    await expect(reuse.or(dialog)).toBeVisible()
    if (await reuse.isVisible()) await reuse.click()
    for (const n of [1, 2]) {
      await expect(dialog).toContainText('"' + n + '"')
      await expect(dialog).toContainText('/fixture/灯塔观测手记-完整摘要.md')
      expect(puts).toHaveLength(n)
      expect(await dialog.evaluate(el => el.scrollWidth === el.clientWidth &&
        [...el.querySelectorAll('*')].every(child => child.getBoundingClientRect().right <= innerWidth + 0.5))).toBe(true)
      await dialog.getByRole('button', { name: n === 1 ? '覆盖云端' : '只留本机' }).click()
    }
    await expect(dialog).toBeHidden()
    await expect(page.getByText('结果只在本机，云端同步失败')).toBeVisible()
    await expect(page.getByText('章节资料 未写')).toBeVisible()
    await expect(page.getByRole('button', { name: '重试同步' })).toHaveCount(0)
    expect(puts).toHaveLength(2)
    expect(puts.every(p => p.endsWith('完整摘要.md'))).toBe(true)
    expect([...targets]).toEqual([expect.stringMatching(/^[a-f0-9]{64}$/)])
    expect(ai.unexpected).toEqual([])
    expect(ai.external).toEqual([])
  } finally {
    await context.close()
    await epub.dispose()
    await server.close()
  }
})
