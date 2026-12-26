import { normalizeDavPath } from '../webdavProxyUtils'
import type { DavContext } from './types'

/** 只用于选名和探测目录清理。普通浏览允许显示部分结果，此处任何不完整信号都中止。 */
export async function completeList(ctx: DavContext, dir: string, token: string): Promise<Set<string> | null> {
  try {
    const base = new URL(ctx.config!.serverUrl)
    const response = await ctx.proxyFetch('PROPFIND', dir, {
      extraHeaders: { Depth: '1', 'X-WebDAV-Target': token, 'Content-Type': 'application/xml' },
      body: '<propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>',
    })
    if (response.status !== 207 || ['X-Dav-Incomplete', 'Content-Range', 'Link', 'X-Next-Page', 'X-Proxy-Error']
      .some(h => response.headers.has(h))) return null
    const xml = new DOMParser().parseFromString(await response.text(), 'application/xml')
    const root = xml.documentElement
    if (root.namespaceURI !== 'DAV:' || root.localName !== 'multistatus' || xml.doctype) return null
    const names = new Set<string>()
    const prefix = decodeURIComponent(base.pathname).replace(/\/+$/, '')
    const expected = normalizeDavPath(dir)
    const parent = expected === '/' ? '' : expected
    let found = false
    for (const row of root.children) {
      if (row.namespaceURI !== 'DAV:' || row.localName !== 'response') return null
      const statuses = [...row.getElementsByTagNameNS('DAV:', 'status')]
      if (!statuses.length || statuses.some(s => !/^HTTP\/\S+ 200\b/i.test(s.textContent?.trim() ?? ''))) return null
      const href = row.getElementsByTagNameNS('DAV:', 'href')[0]?.textContent?.trim()
      if (!href || /%2f|%5c/i.test(href)) return null
      const url = new URL(href, base)
      if (url.origin !== base.origin || url.search || url.hash) return null
      let path = decodeURIComponent(url.pathname).replace(/\/+$/, '')
      if (prefix && (path === prefix || path.startsWith(prefix + '/'))) path = path.slice(prefix.length)
      if (path === parent) {
        if (found || !row.getElementsByTagNameNS('DAV:', 'collection').length) return null
        found = true
      } else {
        if (path.slice(0, path.lastIndexOf('/')) !== parent) return null
        names.add(path.slice(path.lastIndexOf('/') + 1).toLowerCase())
      }
    }
    return found ? names : null
  } catch { return null }
}
