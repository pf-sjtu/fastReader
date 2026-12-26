import { readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, relative, resolve } from 'node:path'
import { onRequest as middleware } from '../../functions/_middleware.js'
import { writeSection } from '../../functions/_lib/kv.js'
import { onRequest as auth } from '../../functions/api/auth/[[action]].js'
import { onRequest as state } from '../../functions/api/state/[[section]].js'
import type { AIState } from '../../src/types/ai'
import { createEnv } from '../__mocks__/memoryKv'
import { createSqliteD1 } from '../__mocks__/sqliteD1'
import { toWebRequest } from '../tour/pagesEmulator'
import { pagesHeadersFor, parsePagesHeaders } from '../tour/pagesHeaders.mjs'

export const TEST_PASSWORD = 'e2e-pass'
const providerId = 'e2e-provider'
export const TEST_MODEL = 'e2e-model'
const ai: AIState = {
  providers: [{
    id: providerId,
    name: 'E2E OpenAI',
    type: 'openai',
    baseUrl: 'https://stub.invalid/v1',
    // 界面需要此标记才能开始处理。这里只存引用形状，没有可用密钥。
    apiKey: { hasSecret: true },
    models: [{ id: TEST_MODEL, enabled: true, source: 'manual', meta: { context: 32768, output: 4096 } }],
  }],
  active: { providerId, modelId: TEST_MODEL },
  defaultTemperature: 0,
}

const mimeTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
}

async function serveStatic(path: string, dist: string, rules: ReturnType<typeof parsePagesHeaders>) {
  const file = resolve(dist, `.${path}`)
  if (relative(dist, file).startsWith('..')) return new Response(null, { status: 404 })

  const candidate = path.endsWith('/') ? resolve(file, 'index.html') : file
  const info = await stat(candidate).catch((error) => {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
  })
  const target = info?.isFile() ? candidate : resolve(dist, 'index.html')
  return new Response(await readFile(target), {
    headers: {
      'content-type': mimeTypes[extname(target)] ?? 'application/octet-stream',
      ...pagesHeadersFor(rules, path),
    },
  })
}

export async function startSmokeServer(options?: { webdav?: Record<string, unknown>; processing?: Record<string, unknown> }) {
  const dist = resolve(process.env.JUHUA_E2E_DIST || 'dist')
  await stat(resolve(dist, 'index.html')).catch((error) => {
    throw new Error('缺少生产构建，请先运行 pnpm build', { cause: error })
  })
  const rules = parsePagesHeaders(await readFile(resolve('public/_headers'), 'utf8'))
  const db = createSqliteD1()
  const env = createEnv({ APP_PASSWORD: TEST_PASSWORD, FASTREADER_DB: db })
  await writeSection(env, 'ai', () => ai, 0)
  await writeSection(env, 'processing', () => ({ processingOptions: { chapterDetectionMode: 'epub-toc', ...options?.processing } }), 0)
  if (options?.webdav) await writeSection(env, 'webdav', () => options.webdav, 0)

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', origin)
      const path = decodeURIComponent(url.pathname)
      let response: Response
      if (path.startsWith('/api/')) {
        const request = toWebRequest(req, url)
        const context = { request, env }
        response = await middleware({
          ...context,
          next: () => {
            if (path.startsWith('/api/auth/')) return auth(context)
            if (path === '/api/state' || path.startsWith('/api/state/')) return state(context)
            if (path === '/api/covers') return Promise.resolve(Response.json({ items: {} }))
            if (path === '/api/catalog') return Promise.resolve(Response.json({ presets: [] }))
            if (path === '/api/catalog/lookup') return Promise.resolve(Response.json({ models: {} }))
            // 未接入任何上游代理。浏览器漏拦 /api/ai 时会在这里得到 404。
            return Promise.resolve(Response.json({ error: 'not_found' }, { status: 404 }))
          },
        })
      } else {
        response = await serveStatic(path, dist, rules)
      }

      for (const [name, value] of response.headers) {
        if (name !== 'set-cookie') res.setHeader(name, value)
      }
      const cookies = response.headers.getSetCookie()
      if (cookies.length) res.setHeader('set-cookie', cookies)
      res.writeHead(response.status)
      res.end(req.method === 'HEAD' ? undefined : Buffer.from(await response.arrayBuffer()))
    } catch (error) {
      console.error(error)
      res.writeHead(500).end('E2E server error')
    }
  })

  await new Promise<void>((listen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      listen()
    })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('缺少测试服务器端口')
  const origin = `http://localhost:${address.port}`
  return {
    origin,
    close: () => new Promise<void>((done, reject) => {
      server.close((error) => error ? reject(error) : done())
      server.closeAllConnections()
    }),
  }
}
