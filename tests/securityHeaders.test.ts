// @vitest-environment node
/** 传输安全与权限策略响应头：_headers 与中间件两处取值必须一致。 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { onRequest as middleware, HSTS, PERMISSIONS_POLICY } from '../functions/_middleware.js'
import { SESSION_COOKIE, createSessionToken } from '../functions/_lib/session.js'
import { createEnv } from './__mocks__/memoryKv'

const headersFile = readFileSync(resolve(__dirname, '..', 'public/_headers'), 'utf8')
const globalRule = headersFile.slice(0, headersFile.indexOf('\n/rich-sandbox/*'))
const valueOf = (name: string) => new RegExp(`^\\s+${name}:\\s*(.+)$`, 'm').exec(globalRule)?.[1]?.trim() ?? ''

describe('public/_headers 全站规则', () => {
  it('HSTS：max-age ≥ 1 年，不带 includeSubDomains / preload', () => {
    const v = valueOf('Strict-Transport-Security')
    expect(Number(/max-age=(\d+)/.exec(v)?.[1])).toBeGreaterThanOrEqual(31536000)
    expect(v).not.toMatch(/includeSubDomains|preload/i)
  })

  it('Permissions-Policy：禁用敏感能力，只对本站放行全屏与剪贴板写入', () => {
    const v = valueOf('Permissions-Policy')
    for (const t of ['camera=()', 'microphone=()', 'geolocation=()', 'payment=()', 'usb=()', 'fullscreen=(self)', 'clipboard-write=(self)']) {
      expect(v).toContain(t)
    }
  })

  it('沙箱页规则不受影响：仍摘除全站 CSP', () => {
    expect(headersFile).toMatch(/\/rich-sandbox\/\*\r?\n\s+! Content-Security-Policy/)
  })
})

describe('中间件响应头', () => {
  it('已登录的 Functions 响应带同样两项，取值与 _headers 一致', async () => {
    const env = createEnv({ APP_PASSWORD: 'pw-h' })
    const token = await createSessionToken(env)
    const res = await middleware({
      request: new Request('https://app.example/api/state', {
        headers: { Cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` },
      }),
      env,
      next: async () => new Response('ok'),
    } as never)
    expect(res.headers.get('Strict-Transport-Security')).toBe(valueOf('Strict-Transport-Security'))
    expect(res.headers.get('Permissions-Policy')).toBe(valueOf('Permissions-Policy'))
    expect(HSTS).toBe(valueOf('Strict-Transport-Security'))
    expect(PERMISSIONS_POLICY).toBe(valueOf('Permissions-Policy'))
  })

  it('401 与静态响应也带', async () => {
    const env = createEnv({ APP_PASSWORD: 'pw-h' })
    const denied = await middleware({ request: new Request('https://app.example/api/state'), env, next: async () => new Response('x') } as never)
    expect(denied.status).toBe(401)
    expect(denied.headers.get('Strict-Transport-Security')).toBe(HSTS)
    const page = await middleware({ request: new Request('https://app.example/'), env, next: async () => new Response('<html>') } as never)
    expect(page.headers.get('Permissions-Policy')).toBe(PERMISSIONS_POLICY)
  })
})
