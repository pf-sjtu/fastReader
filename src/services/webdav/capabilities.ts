import { webdavTargetKey, webdavTargetToken } from '../webdavProxyUtils'
import { completeList } from './completeList'
import type { DavContext } from './types'
import { isProxyErrorResponse } from './errors'

export type Reliability = 'verified' | 'unknown' | 'unreliable'
export interface DavCapabilities {
  create: Reliability
  replace: Reliability
  leftovers?: string[]
}
export const DAV_CAPABILITY_EVENT = 'juhua:dav-capability'
export const isStrongTag = (etag?: string | null): etag is string => !!etag && /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(etag)
const unknown = (): DavCapabilities => ({ create: 'unknown', replace: 'unknown' })
const memory = new Map<string, DavCapabilities>()

function storageKey(target: string, directory?: string) {
  const [server, user, sync] = JSON.parse(target)
  const dir = (directory || sync).replace(/\/+$/, '') || '/'
  return 'juhua-dav-capability:' + JSON.stringify([server, user, dir])
}
export function readDavCapabilities(target: string, directory?: string): DavCapabilities {
  const key = storageKey(target, directory)
  const fallback = memory.get(key)
  if (fallback) return fallback
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null')
    const state = (s: unknown) => s === 'verified' || s === 'unreliable' ? s : 'unknown'
    return {
      create: state(value?.create), replace: state(value?.replace),
      ...(Array.isArray(value?.leftovers) ? { leftovers: value.leftovers.filter((s: unknown) => typeof s === 'string') } : {}),
    }
  } catch { return unknown() }
}

function record(target: string, dir: string, result: DavCapabilities) {
  const key = storageKey(target, dir)
  try {
    localStorage.setItem(key, JSON.stringify(result))
    memory.delete(key)
  } catch { memory.set(key, result) }
  window.dispatchEvent(new Event(DAV_CAPABILITY_EVENT))
}

/** 仅用户点「验证写入」后执行。目录和文件均要求 201，新建响应丢失时绝不递归清理。 */
export async function probeCapabilities(ctx: DavContext, target: string, dir: string): Promise<DavCapabilities> {
  const token = await webdavTargetToken(target)
  const root = dir.replace(/\/+$/, '') + '/juhua-test-' + crypto.randomUUID()
  const path = root + '/sample.txt'
  const prior = readDavCapabilities(target, dir)
  const result = unknown()
  const leftovers = new Set(prior.leftovers)
  const nonce = crypto.randomUUID()
  const samples = ['a', 'bb', 'ccc', 'dddd'].map(s => nonce + '-' + s)
  let created = false
  let ownsFile = false
  const send = async (method: string, name: string, headers = {}, body?: string) => {
    if (!ctx.config || webdavTargetKey(ctx.config) !== target) throw new Error('target-changed')
    const r = await ctx.proxyFetch(method, name, {
      extraHeaders: { 'X-WebDAV-Target': token, ...headers }, body, signal: AbortSignal.timeout(20000),
    })
    if (isProxyErrorResponse(r)) throw new Error('proxy-error')
    return r
  }
  const read = async () => {
    const response = await send('GET', path)
    if (response.status !== 200) throw new Error('read-failed')
    const text = await response.text()
    if (!samples.includes(text)) throw new Error('unexpected-content')
    return { text, etag: response.headers.get('ETag') }
  }
  const put = (sample: number, tag?: string) => send('PUT', path, tag ? { 'If-Match': tag } : { 'If-None-Match': '*' }, samples[sample])
  async function check() {
    leftovers.add(root)
    const mkdir = await send('MKCOL', root)
    if (mkdir.status !== 201) {
      if (mkdir.status === 405) leftovers.delete(root)
      return
    }
    created = true
    if ((await put(0)).status !== 201) return
    if ((await read()).text !== samples[0]) return
    ownsFile = true
    const duplicate = await put(1)
    if (duplicate.ok) result.create = 'unreliable'
    const before = await read()
    if (before.text !== samples[0]) result.create = 'unreliable'
    else if (duplicate.status === 412) result.create = 'verified'
    if (!isStrongTag(before.etag)) return
    if (!(await put(2, before.etag)).ok) return
    const after = await read()
    if (after.text !== samples[2] || !isStrongTag(after.etag) || after.etag === before.etag) return
    const stale = await put(3, before.etag)
    if (stale.ok) result.replace = 'unreliable'
    const final = await read()
    if (final.text !== samples[2]) result.replace = 'unreliable'
    else if (stale.status === 412 && final.etag === after.etag) result.replace = 'verified'
  }
  async function cleanup() {
    if (!created) return
    if (ownsFile) {
      const current = await read()
      if (!(await send('DELETE', path, isStrongTag(current.etag) ? { 'If-Match': current.etag } : {})).ok) return
    }
    if ((await completeList(ctx, root, token))?.size !== 0) return
    if (!(await send('DELETE', root)).ok) return
    if ((await send('PROPFIND', root, { Depth: '0' })).status === 404) leftovers.delete(root)
  }
  await check().catch(() => {}) // 未完成读回的操作保留「未知」。
  await cleanup().catch(() => {}) // 不确定是否清理成功时保留具体位置。
  for (const op of ['create', 'replace'] as const) {
    if (prior[op] === 'unreliable' && result[op] === 'unknown') result[op] = 'unreliable'
  }
  if (leftovers.size) result.leftovers = [...leftovers]
  record(target, dir, result)
  return result
}
