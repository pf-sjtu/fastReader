import type { Page } from '@playwright/test'

/** 本地路由实现条件写的测试才启用。未配置的服务器仍按未知处理。 */
export async function verifiedDav(page: Page, username: string, directories: string[]) {
  await page.addInitScript(({ user, dirs }) => {
    for (const directory of dirs) {
      const key = JSON.stringify(['https://dav.invalid', user, directory])
      localStorage.setItem('juhua-dav-capability:' + key, JSON.stringify({ create: 'verified', replace: 'verified' }))
    }
  }, { user: username, dirs: directories })
}
