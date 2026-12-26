import { confirmAction } from '@/lib/confirmAction'
import i18n from '@/i18n'
import { normalizeDavPath, webdavTargetKey, webdavTargetToken } from '../webdavProxyUtils'
import { readDavCapabilities, isStrongTag } from './capabilities'
import { isProxyErrorResponse } from './errors'
import type { DavContext, WebDAVOperationResult } from './types'
import { putFileContents } from './transfer'

export interface DavWriteOptions {
  interactive?: boolean
  directory?: string
  wholeWithoutTag?: { previousText: string }
}

const changed = { success: false, status: 409, error: 'WebDAV 同步目标已切换' }

/** 每个前台写入单独确认。后台只用已验证的操作，不降级重发。 */
export async function guardedPut(
  ctx: DavContext, path: string, body: string | ArrayBuffer | Blob, overwrite: boolean,
  tag?: string, target?: string, options?: DavWriteOptions,
): Promise<WebDAVOperationResult<boolean>> {
  const cfg = ctx.config
  const blocked = { success: false, status: 428, error: i18n.t('davSafety.blocked') }
  if (!cfg) return changed
  const key = webdavTargetKey(cfg)
  const dir = options?.directory || cfg.syncPath || '/fastReader'
  const normalizedDir = normalizeDavPath(dir).replace(/\/$/, '')
  if (!normalizeDavPath(path).startsWith(normalizedDir + '/')) return blocked
  const current = () => !!ctx.config && webdavTargetKey(ctx.config) === key &&
    (!options?.directory || cfg.browsePath === ctx.config.browsePath)
  const op = overwrite ? 'replace' : 'create'
  const reliability = () => readDavCapabilities(key, dir)[op]
  const state = reliability()
  if (state === 'unreliable' || (tag !== undefined && (!overwrite || !isStrongTag(tag)))) return blocked
  const weak = overwrite && !tag
  if (weak && !options?.wholeWithoutTag) return blocked
  const risk = weak || state === 'unknown'
  if (risk && !options?.interactive) return blocked
  const token = await webdavTargetToken(key)
  if (!current() || (target && target !== token)) return changed
  if (risk && !await confirmAction({
    title: i18n.t('davSafety.risk'),
    description: [path, i18n.t(weak ? 'davSafety.weak' : 'davSafety.untested'), i18n.t('davSafety.concurrent')].join('\n'),
    action: i18n.t('davSafety.once'),
  })) return blocked

  const check = async () => {
    if (!current()) return changed
    if (reliability() !== state) return blocked
    if (risk) {
      const response = await ctx.proxyFetch('GET', path, { extraHeaders: { 'X-WebDAV-Target': token } })
      if (isProxyErrorResponse(response)) return response.status === 409 ? changed : blocked
      if (response.status !== 200 && response.status !== 404) return blocked
      const matches = !overwrite ? response.status === 404
        : response.status === 200 && (weak ? (await response.text()) === options!.wholeWithoutTag!.previousText
          : response.headers.get('ETag') === tag)
      if (!matches) return { success: false, status: 412, error: '文件已变化或无法核对' }
      if (!current() || reliability() !== state) return blocked
    }
  }
  return putFileContents(ctx, path, body, overwrite, tag, token, check)
}
