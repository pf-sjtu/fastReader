import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: '**/*.e2e.ts',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'tmp/e2e-report', open: 'never' }],
  ],
  outputDir: 'tmp/e2e-results',
  use: {
    browserName: 'chromium',
    actionTimeout: 15_000,
    locale: 'zh-CN',
    serviceWorkers: 'block',
    trace: 'retain-on-failure-and-retries',
    // 浏览器网络层白名单：禁系统/回环代理且非本机域名全解析为 NOTFOUND，即便出现本机 302 跳转外部域名也直接阻断。
    launchOptions: {
      args: [
        '--no-proxy-server',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
      ],
    },
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'narrow', use: { viewport: { width: 390, height: 844 } } },
  ],
})
