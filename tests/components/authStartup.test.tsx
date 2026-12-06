import { afterEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import { AuthGate } from '@/components/auth/AuthGate'
import { sharedApi } from '@/services/shared/api'
import { mount, waitFor, type Mounted } from '../uiTestUtils'

let view: Mounted | undefined
const startupTimeout = 15_000

afterEach(() => {
  view?.unmount()
  view = undefined
  vi.restoreAllMocks()
})

describe('认证后的共享状态启动', () => {
  it('未登录时只显示登录页，不读取共享状态', async () => {
    vi.spyOn(sharedApi, 'me').mockResolvedValue(false)
    const load = vi.spyOn(sharedApi, 'getState')

    view = mount(<AuthGate><div data-app-ready /></AuthGate>)
    await waitFor(() => expect(view?.container.querySelector('input[type="password"]')).toBeTruthy())
    expect(load).not.toHaveBeenCalled()
    expect(view.container.querySelector('[data-app-ready]')).toBeNull()
  })

  it('挂载应用前先注册 store，再用服务器状态填充它', async () => {
    vi.spyOn(sharedApi, 'me').mockResolvedValue(true)
    vi.spyOn(sharedApi, 'getState').mockResolvedValue({
      initialized: true,
      sections: {
        webdav: {
          rev: 1,
          updatedAt: '2026-01-01T00:00:00Z',
          data: { enabled: true, serverUrl: 'https://example.com/books' },
        },
      },
      missing: [],
    })

    view = mount(<AuthGate><div data-app-ready /></AuthGate>)
    await waitFor(() => expect(view?.container.querySelector('[data-app-ready]')).toBeTruthy(), startupTimeout)

    // 就绪后才从测试导入，避免测试先于 AuthGate 执行模块注册。
    const { useWebDAVStore } = await import('@/stores/webdav')
    expect(useWebDAVStore.getState().webdavConfig).toMatchObject({
      enabled: true,
      serverUrl: 'https://example.com/books',
    })
  })

  it('服务器没有共享状态时进入初始化向导', async () => {
    vi.spyOn(sharedApi, 'me').mockResolvedValue(true)
    vi.spyOn(sharedApi, 'getState').mockResolvedValue({
      initialized: false,
      sections: {},
      missing: ['ai', 'processing', 'webdav', 'prompts', 'history', 'batch', 'usage', 'modelQuirks', 'collections'],
    })

    view = mount(<AuthGate><div data-app-ready /></AuthGate>)
    await waitFor(() => expect(view?.container.textContent).toContain(i18n.t('init.title')), startupTimeout)
    expect(view.container.querySelector('[data-app-ready]')).toBeNull()
  })
})
