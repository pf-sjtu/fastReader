import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useConfirmation } from '@/lib/confirmAction'
import { probeCapabilities, readDavCapabilities } from '@/services/webdav/capabilities'
import { guardedPut } from '@/services/webdav/writePolicy'
import { completeList } from '@/services/webdav/completeList'
import { webdavTargetKey, webdavTargetToken } from '@/services/webdavProxyUtils'
import { alternatePath, resolveImportTarget, saveImported, type ImportSaveIO } from '@/services/import/saveImported'
import { proxyDataResponse } from '../../functions/_lib/proxyResponse.js'
import type { DavContext } from '@/services/webdav/types'

const config = { serverUrl: 'https://dav.invalid/dav/', username: 'test', syncPath: '/books', enabled: true }
const key = webdavTargetKey(config)
const dir = config.syncPath
const configKey = 'juhua-dav-capability:' + key

function listing(path: string, children: string[] = [], headers = {}) {
  const entry = (href: string, folder: boolean) =>
    '<d:response><d:href>/dav' + encodeURI(href) + '</d:href><d:propstat><d:prop><d:resourcetype>' +
      (folder ? '<d:collection/>' : '') + '</d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>'
  return new Response('<d:multistatus xmlns:d="DAV:">' + entry(path + '/', true) +
    children.map(name => entry(path + '/' + name, false)).join('') + '</d:multistatus>', { status: 207, headers })
}

function fixture(mode = 'safe') {
  let created = false
  let text = ''
  let version = 0
  const calls: string[] = []
  const ctx = {
    config: { ...config }, client: null,
    runExclusive: async <T>(work: () => Promise<T>) => work(),
    isBrowserProxyMode: () => true,
    proxyFetch: async (method, path, opts) => {
      calls.push(method)
      expect(opts?.extraHeaders?.['X-WebDAV-Target']).toBe(await webdavTargetToken(key))
      const status = (s: number) => new Response(null, { status: s })
      const tag = '"' + version + '"'
      if (method === 'MKCOL') {
        if (mode === 'exists') return status(405)
        created = true
        if (mode === 'lost') throw new Error('offline')
        return status(201)
      }
      if (method === 'PUT') {
        if (mode !== 'ignore' && text && opts?.extraHeaders?.['If-None-Match'] === '*') return status(412)
        const match = opts?.extraHeaders?.['If-Match']
        if (mode !== 'ignore' && match && match !== tag) return status(412)
        const before = text
        text = String(opts?.body)
        version++
        return status(before ? 204 : 201)
      }
      if (method === 'GET') return text ? new Response(text, { headers: { ETag: mode === 'weak' ? 'W/' + tag : tag } }) : status(404)
      if (method === 'DELETE') {
        if (mode === 'leftover') return status(403)
        if (path.endsWith('.txt')) text = ''
        else created = false
        return status(204)
      }
      if (method === 'PROPFIND' && created) return listing(path, mode === 'intruder' ? ['foreign.md'] : [])
      return status(404)
    },
  } as DavContext
  return { ctx, calls, externalEdit: (value: string) => { text = value; version++ } }
}

beforeEach(() => localStorage.removeItem(configKey))
afterEach(() => {
  useConfirmation.getState().pending?.respond(false)
  localStorage.removeItem(configKey)
})

it.each([
  ['safe', 'verified', 'verified', 14],
  ['ignore', 'unreliable', 'unreliable', 14],
  ['weak', 'verified', 'unknown', 10],
  ['exists', 'unknown', 'unknown', 1],
  ['lost', 'unknown', 'unknown', 1],
])('条件验证 %s，统计完整请求并按账户和目录隔离', async (mode, create, replace, count) => {
  const { ctx, calls } = fixture(String(mode))
  const result = await probeCapabilities(ctx, key, dir)
  expect(result).toMatchObject({ create, replace })
  expect(calls).toHaveLength(Number(count))
  expect(readDavCapabilities(key)).toMatchObject({ create, replace })
  expect(readDavCapabilities(key, '/other').create).toBe('unknown')
  expect(readDavCapabilities(webdavTargetKey({ ...config, username: 'new' })).create).toBe('unknown')
  expect(!!result.leftovers?.length).toBe(mode === 'lost')
})
it.each(['intruder', 'leftover'])('清理异常 %s 不递归删除，结果可再次查看', async mode => {
  const { ctx, calls } = fixture(mode)
  await probeCapabilities(ctx, key, dir)
  expect(calls.filter(m => m === 'DELETE')).toHaveLength(1)
  expect(readDavCapabilities(key).leftovers?.[0]).toMatch(/^\/books\/juhua-test-/)
})

it('后台拒绝未知，单次授权后重读并条件提交，下一文件不能沿用', async () => {
  const { ctx, calls } = fixture()
  expect((await guardedPut(ctx, '/books/a.md', 'a', false)).status).toBe(428)
  const result = guardedPut(ctx, '/books/a.md', 'a', false, undefined, undefined, { interactive: true })
  await vi.waitFor(() => expect(useConfirmation.getState().pending).toBeTruthy())
  expect(calls).toEqual([])
  useConfirmation.getState().pending!.respond(true)
  expect((await result).success).toBe(true)
  expect((await guardedPut(ctx, '/books/b.md', 'b', false)).status).toBe(428)
  expect(calls).toEqual(['GET', 'PUT'])
})

it('未知端点对无强标签局部更新不弹窗，整书获准后发现内容改变也不写', async () => {
  const { ctx, calls, externalEdit } = fixture()
  expect((await guardedPut(ctx, '/books/p.md', 'p', true, undefined, undefined, { interactive: true })).status).toBe(428)
  const result = guardedPut(ctx, '/books/p.md', 'p', true, undefined, undefined, {
    interactive: true, wholeWithoutTag: { previousText: 'old' },
  })
  await vi.waitFor(() => expect(useConfirmation.getState().pending).toBeTruthy())
  externalEdit('new')
  useConfirmation.getState().pending!.respond(true)
  expect((await result).status).toBe(412)
  expect(calls).toEqual(['GET'])
})

it('已知不可靠不写入，已验证后竞争创建收到 412 也不撤销条件重发', async () => {
  const { ctx, calls, externalEdit } = fixture()
  externalEdit('device-b')
  localStorage.setItem(configKey, JSON.stringify({ create: 'unreliable' }))
  expect((await guardedPut(ctx, '/books/book.md', 'a', false, undefined, undefined, { interactive: true })).status).toBe(428)
  localStorage.setItem(configKey, JSON.stringify({ create: 'verified' }))
  expect((await guardedPut(ctx, '/books/book.md', 'a', false)).status).toBe(412)
  expect(calls).toEqual(['PUT'])
})

it.each(['empty', '20', 'paged'])('目录选名 %s 复用完整列表，最终写入前只复核一次', async mode => {
  const { ctx } = fixture()
  const entries = mode === '20' ? ['甲.epub', '甲.PDF', ...Array.from({ length: 20 }, (_, i) =>
    (i === 0 ? '甲（网页）' : '甲（网页） (' + (i + 1) + ')') + '.md')] : []
  const token = await webdavTargetToken(key)
  const list = vi.fn(async () => proxyDataResponse(listing(dir, entries,
    mode === 'paged' ? { Link: '<next>; rel="next"' } : {}), {}, 'PROPFIND'))
  ctx.proxyFetch = list
  const io: ImportSaveIO = { listNames: () => completeList(ctx, dir, token), exists: vi.fn(async () => 'missing' as const),
    create: vi.fn(async () => 'ok' as const) }
  const choice = await resolveImportTarget(io, dir, '甲', '（网页）')
  if (choice.kind === 'ok') {
    expect(choice.stem).toBe(mode === '20' ? '甲（网页） (21)' : '甲')
    await saveImported(io, dir + '/' + choice.stem + '.md', 'text')
  } else expect(mode).toBe('paged')
  expect(list).toHaveBeenCalledOnce()
  expect(io.exists).toHaveBeenCalledTimes(mode === 'paged' ? 0 : 1)
  expect(io.create).toHaveBeenCalledTimes(mode === 'paged' ? 0 : 1)
  if (mode === 'paged') expect(await alternatePath(io, dir, '甲')).toBeNull()
})
