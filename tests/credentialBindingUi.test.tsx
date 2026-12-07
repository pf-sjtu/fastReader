import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stringify } from 'yaml'
import { onRequest as stateHandler } from '../functions/api/state/[[section]].js'
import { readSection } from '../functions/_lib/kv.js'
import { ConfigExportImport } from '../src/components/ConfigExportImport'
import { ProviderWizard } from '../src/components/project/config/ProviderWizard'
import { WebDAVConfig } from '../src/components/project/WebDAVConfig'
import { ConfigExportService } from '../src/services/configExportService'
import { flushSection, loadAll, useSyncStatusStore } from '../src/services/shared/sharedState'
import { useConfigStore } from '../src/stores/configStore'
import { getPendingSecrets, useAIConfigStore } from '../src/stores/ai-config'
import { useWebDAVStore } from '../src/stores/webdav'
import i18n from '../src/i18n'
import { createEnv } from './__mocks__/memoryKv'
import { createSqliteD1 } from './__mocks__/sqliteD1'
import { click, findButton, mount, stubDomForRadix, typeInto, waitFor, type Mounted } from './uiTestUtils'

const OLD = 'virtual-ui-secret-old'
const NEXT = 'virtual-ui-secret-next'
const provider = { id: 'saved', name: 'Saved', type: 'openai', baseUrl: 'https://provider.example/v1', models: [{ id: 'm', enabled: true }] }
const webdav = { enabled: true, serverUrl: 'https://dav.example/dav', username: 'reader', syncPath: '/data' }
const t = (key: string) => i18n.t(key)
const input = (id: string) => document.getElementById(id) as HTMLInputElement
const button = (key: string) => findButton(t(key))!

let app: Mounted | undefined
let env: ReturnType<typeof createEnv>
let intercept: ((request: Request) => Promise<Response> | undefined) | undefined

function route(request: Request) {
  return stateHandler({ request, env })
}

beforeEach(async () => {
  stubDomForRadix()
  env = createEnv({ FASTREADER_DB: createSqliteD1() })
  intercept = undefined
  await env.FASTREADER_KV.put('state:ai', JSON.stringify({ rev: 1, data: {
    providers: [{ ...provider, apiKey: OLD }], active: { providerId: provider.id, modelId: 'm' }, defaultTemperature: 0.7,
  } }))
  await env.FASTREADER_KV.put('state:webdav', JSON.stringify({ rev: 1, data: { ...webdav, password: OLD } }))
  vi.stubGlobal('fetch', vi.fn((path: string, init: RequestInit) => {
    if (!path.startsWith('/api/state')) throw new Error('Unexpected request in offline test')
    const request = new Request(`https://app.example${path}`, init)
    return intercept?.(request) ?? route(request)
  }))
  await loadAll()
})

afterEach(async () => {
  app?.unmount()
  app = undefined
  await Promise.all([flushSection('ai'), flushSection('webdav')])
  vi.unstubAllGlobals()
})

describe('凭据设置与保存反馈', () => {
  it('AI 向导更换地址时要求重输，显式清除后才保存并关闭', async () => {
    const onOpenChange = vi.fn()
    app = mount(<ProviderWizard open provider={useAIConfigStore.getState().ai.providers[0]} onOpenChange={onOpenChange}
      catalog={{ status: 'ready', presets: [], degraded: false }} />)
    typeInto(input('wizard-base-url'), 'https://second.example/v2')
    expect(button('common.save').disabled).toBe(true)
    expect(document.body.textContent).toContain(t('credentials.reentry'))
    expect(await readSection(env, 'ai')).toMatchObject({ rev: 1, data: { providers: [{ baseUrl: provider.baseUrl, apiKey: OLD }] } })

    click(button('credentials.clear'))
    click(button('common.save'))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    const result = await readSection(env, 'ai')
    expect(result).toMatchObject({ rev: 2, data: { providers: [{ baseUrl: 'https://second.example/v2' }] } })
    expect(result?.data.providers[0]).not.toHaveProperty('apiKey')
  })

  it('收到凭据重输错误时，向导保留草稿，保持打开并允许重试', async () => {
    const closed = vi.fn()
    intercept = (request) => request.method === 'PUT' && request.url.endsWith('/ai')
      ? Promise.resolve(Response.json({ error: 'credential_reentry_required', section: 'ai', items: [{ index: 0 }] }, { status: 422 }))
      : undefined
    app = mount(<ProviderWizard open provider={useAIConfigStore.getState().ai.providers[0]} onOpenChange={closed}
      catalog={{ status: 'ready', presets: [], degraded: false }} />)
    typeInto(input('wizard-name'), 'Renamed')
    const logs = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      click(button('common.save'))
      await waitFor(() => expect(document.body.textContent).toContain(t('credentials.reentry')))
      expect(input('wizard-name').value).toBe('Renamed')
      expect(closed).not.toHaveBeenCalled()
      expect(await readSection(env, 'ai')).toMatchObject({ rev: 1 })
      expect(JSON.stringify(logs.mock.calls)).not.toContain(OLD)
      intercept = undefined
      typeInto(input('wizard-api-key'), NEXT)
      click(button('common.save'))
      await waitFor(() => expect(closed).toHaveBeenCalledWith(false))
      expect(await readSection(env, 'ai')).toMatchObject({ rev: 2, data: { providers: [{ name: 'Renamed', apiKey: NEXT }] } })
    } finally {
      logs.mockRestore()
      intercept = undefined
    }
  })

  it('WebDAV 账号编辑留在表单，填写新密码后成组保存', async () => {
    app = mount(<WebDAVConfig />)
    typeInto(input('username'), 'reader-two')
    expect(button('credentials.saveConnection').disabled).toBe(true)
    expect(document.body.textContent).toContain(t('credentials.reentry'))
    expect(useWebDAVStore.getState().webdavConfig.username).toBe('reader')
    typeInto(input('password'), NEXT)
    click(button('credentials.saveConnection'))
    await waitFor(() => expect(input('password').value).toBe(''))
    expect(await readSection(env, 'webdav')).toMatchObject({ rev: 2, data: { username: 'reader-two', password: NEXT } })

    click(button('webdav.config.clearPassword'))
    click(button('credentials.saveConnection'))
    await waitFor(() => expect(findButton(t('credentials.saveConnection'))).toBeUndefined())
    const cleared = await readSection(env, 'webdav')
    expect(cleared).toMatchObject({ rev: 3, data: { username: 'reader-two' } })
    expect(cleared?.data).not.toHaveProperty('password')
  })

  it('收到并发 WebDAV 改动时，待提交密码不会随合并改绑到另一个服务器', async () => {
    const put = new Request('https://app.example/api/state/webdav', {
      method: 'PUT', headers: { 'If-Match': '1' },
      body: JSON.stringify({ data: { ...webdav, serverUrl: 'https://remote.example/dav', password: NEXT } }),
    })
    expect((await route(put)).status).toBe(200)
    useWebDAVStore.getState().updateWebDAVCredentials({ ...webdav, username: 'local' }, 'virtual-local-password')
    expect(await flushSection('webdav')).toBe(false)
    expect(await readSection(env, 'webdav')).toMatchObject({ data: { serverUrl: 'https://remote.example/dav', username: 'reader', password: NEXT } })
    expect(useWebDAVStore.getState().webdavConfig.password).toEqual({ hasSecret: true })
  })

  it('较早提交成功后仍发送在途期间新输入的密钥', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    intercept = async (request) => {
      intercept = undefined
      await gate
      return route(request)
    }
    useAIConfigStore.getState().setProviderSecret(provider.id, 'virtual-first-write')
    const first = flushSection('ai')
    useAIConfigStore.getState().setProviderSecret(provider.id, NEXT)
    const second = flushSection('ai')
    release()
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(await readSection(env, 'ai')).toMatchObject({ rev: 3, data: { providers: [{ apiKey: NEXT }] } })
    expect(getPendingSecrets()).toEqual({})
  })
})

describe('配置导入', () => {
  const config = (apiKey?: string | null) => ({ version: '2.0.0', config: {
    ai: { providers: [{ ...provider, baseUrl: 'https://second.example/v2', apiKey }] },
    webdav: { ...webdav, enabled: false },
  } })

  it('YAML 同身份可复用，JSON 显式 null 清除，旧版占位符不会成为密码', async () => {
    const same = ConfigExportService.importConfig(stringify({ version: '2.0.0', config: {
      ai: { providers: [{ ...provider, baseUrl: 'https://PROVIDER.example:443/v1/', apiKey: '${DEMO_KEY}' }] }, webdav,
    } }))
    expect(await useConfigStore.getState().saveImportPlan(same)).toEqual({ success: true })
    expect(await readSection(env, 'ai')).toMatchObject({ data: { providers: [{ apiKey: OLD }] } })
    const clear = ConfigExportService.importConfig(JSON.stringify(config(null)))
    expect(await useConfigStore.getState().saveImportPlan(clear)).toEqual({ success: true })
    expect((await readSection(env, 'ai'))?.data.providers[0]).not.toHaveProperty('apiKey')
    const legacy = ConfigExportService.importConfig(stringify({ version: '1.0.0', config: {
      aiConfigManager: { providers: [{ provider: 'openai', apiUrl: provider.baseUrl, apiKey: '${DEMO_KEY}', model: 'm' }] },
      webdavConfig: { ...webdav, password: '${DEMO_DAV}' },
    } }))
    expect(legacy.providerSecrets).toEqual({})
    expect(legacy.webdavPassword).toBeUndefined()
  })

  it('导入页阻止旧密钥换端点，并在为新端点提供密钥后报告成功', async () => {
    app = mount(<ConfigExportImport />)
    const uploadText = (value: unknown) => {
      const area = document.querySelector('textarea')!
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      act(() => {
        set.call(area, JSON.stringify(value))
        area.dispatchEvent(new Event('input', { bubbles: true }))
      })
      click(button('configIO.previewButton'))
      click(button('configIO.importButton'))
    }
    uploadText(config())
    await waitFor(() => expect(document.body.textContent).toContain(t('credentials.importErrors.credential_reentry_required')))
    expect(await readSection(env, 'ai')).toMatchObject({ rev: 1, data: { providers: [{ baseUrl: provider.baseUrl, apiKey: OLD }] } })
    expect(useAIConfigStore.getState().ai.providers[0].baseUrl).toBe(provider.baseUrl)

    uploadText(config(NEXT))
    await waitFor(() => expect(document.body.textContent).toContain(t('configIO.importSuccessDetail')))
    expect(await readSection(env, 'ai')).toMatchObject({ rev: 2, data: { providers: [{ baseUrl: 'https://second.example/v2', apiKey: NEXT }] } })
    expect(useSyncStatusStore.getState().writeErrors.ai).toBeUndefined()
  })

  it('导入 WebDAV 更换账号时，只有明确替换或清除密码才保存', async () => {
    const plan = (password?: null) => ConfigExportService.importConfig(JSON.stringify({ version: '2.0.0', config: {
      ai: { providers: [provider] }, webdav: { ...webdav, username: 'imported', password },
    } }))
    expect(await useConfigStore.getState().saveImportPlan(plan())).toEqual({ success: false, code: 'credential_reentry_required' })
    expect(await readSection(env, 'webdav')).toMatchObject({ rev: 1, data: { username: webdav.username, password: OLD } })
    expect(await useConfigStore.getState().saveImportPlan(plan(null))).toEqual({ success: true })
    const cleared = await readSection(env, 'webdav')
    expect(cleared).toMatchObject({ rev: 2, data: { username: 'imported' } })
    expect(cleared?.data).not.toHaveProperty('password')
  })

  it('1.0.0 脱敏重导入按作用域沿用原服务商并保留密钥，显式 null 清除旧密钥，有歧义时拒保存', async () => {
    const legacyRedacted = ConfigExportService.importConfig(stringify({ version: '1.0.0', config: {
      aiConfigManager: { providers: [{ provider: 'openai', apiUrl: 'https://PROVIDER.example:443/v1/', apiKey: '${DEMO_KEY}', model: 'm' }] },
      webdavConfig: { ...webdav, password: '${DEMO_DAV}' },
    } }))
    expect(await useConfigStore.getState().saveImportPlan(legacyRedacted)).toEqual({ success: true })
    expect(await readSection(env, 'ai')).toMatchObject({ data: { providers: [{ id: provider.id, apiKey: OLD }] } })

    const legacyClear = ConfigExportService.importConfig(JSON.stringify({ version: '1.0.0', config: {
      aiConfigManager: { providers: [{ provider: 'openai', apiUrl: provider.baseUrl, apiKey: null, model: 'm' }] },
      webdavConfig: { ...webdav, password: '${DEMO_DAV}' },
    } }))
    expect(await useConfigStore.getState().saveImportPlan(legacyClear)).toEqual({ success: true })
    expect((await readSection(env, 'ai'))?.data.providers[0]).not.toHaveProperty('apiKey')

    // 同一作用域有两条服务商时，旧版缺 id 导入无法唯一匹配 → 返回 credential_reentry_required
    useAIConfigStore.getState().addProvider({ name: 'Dup', type: 'openai', baseUrl: provider.baseUrl, models: [] })
    expect(await flushSection('ai')).toBe(true)
    expect(await useConfigStore.getState().saveImportPlan(legacyRedacted)).toEqual({
      success: false,
      code: 'credential_reentry_required',
    })
  })
})

describe('AI 向导 422 失败回滚', () => {
  it('收到 422 后选择丢弃，本地 store 保持失败前快照不残留坏配置', async () => {
    const onOpenChange = vi.fn()
    // 模拟另一设备已改端点且当前保存返回 422
    intercept = (request) => request.method === 'PUT' && request.url.endsWith('/ai')
      ? Promise.resolve(Response.json({ error: 'credential_reentry_required', section: 'ai', items: [{ index: 0 }] }, { status: 422 }))
      : undefined
    app = mount(<ProviderWizard open onOpenChange={onOpenChange} provider={useAIConfigStore.getState().ai.providers[0]}
      catalog={{ status: 'ready', presets: [], degraded: false }} />)
    typeInto(input('wizard-name'), 'Temp Failed Name')
    const logs = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      click(button('common.save'))
      await waitFor(() => expect(document.body.textContent).toContain(t('credentials.reentry')))
      // 失败后 store 已立即回滚，不残留失败中的名称
      expect(useAIConfigStore.getState().ai.providers[0].name).toBe(provider.name)
      click(button('common.cancel'))
      await waitFor(() => expect(document.body.textContent).toContain(t('aiProvider.discard')))
      click(button('aiProvider.discard'))
      expect(onOpenChange).toHaveBeenCalledWith(false)
      expect(useAIConfigStore.getState().ai.providers[0].name).toBe(provider.name)
    } finally {
      logs.mockRestore()
      intercept = undefined
    }
  })

  it('并发 409 合并更新服务端快照后若写回失败，不将旧快照盖回远端新值', async () => {
    const onOpenChange = vi.fn()
    // 远端先把服务商改成新端点与新密钥（rev 2）
    const remote = await route(new Request('https://app.example/api/state/ai', {
      method: 'PUT',
      headers: { 'If-Match': '1' },
      body: JSON.stringify({ data: {
        providers: [{ ...provider, name: 'Remote Updated', baseUrl: 'https://remote.example/v2', apiKey: NEXT }],
        active: { providerId: provider.id, modelId: 'm' },
        defaultTemperature: 0.7,
      } }),
    }))
    expect(remote.status).toBe(200)
    // 第二次重试（合并后）也失败返回 500，迫使 flushSection 返回 false
    let puts = 0
    intercept = (request) => {
      if (request.method === 'PUT' && request.url.endsWith('/ai')) {
        puts++
        if (puts >= 2) return Promise.resolve(Response.json({ error: 'internal_error' }, { status: 500 }))
      }
      return undefined
    }
    app = mount(<ProviderWizard open onOpenChange={onOpenChange} provider={useAIConfigStore.getState().ai.providers[0]}
      catalog={{ status: 'ready', presets: [], degraded: false }} />)
    typeInto(input('wizard-name'), 'Local Edit')
    const logs = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      click(button('common.save'))
      await waitFor(() => expect(document.body.textContent).toContain(t('credentials.unsaved')))
      // 本地 store 应保持远端最新快照，而不是旧的 Saved / provider.example
      expect(useAIConfigStore.getState().ai.providers[0].name).toBe('Remote Updated')
      expect(useAIConfigStore.getState().ai.providers[0].baseUrl).toBe('https://remote.example/v2')
    } finally {
      logs.mockRestore()
      intercept = undefined
    }
  })
})
