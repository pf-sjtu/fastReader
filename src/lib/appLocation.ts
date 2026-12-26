import type { CompanionTab } from '@/stores/readingFocus'

export type BookLocation = { view: 'book'; id: string; ch?: number; tab?: CompanionTab }
export type AppLocation = { view: 'library' | 'setup' } | { view: 'list'; id: string } | BookLocation
const tabs: readonly CompanionTab[] = ['graph', 'timeline', 'people', 'overall', 'study', 'ask', 'quiz', 'notes', 'source']
const opaqueId = /^[A-Za-z0-9_-]{1,100}$/

/** 只认应用自己能生成的地址。序号从 1 开始，不把原文章 id 暴露到地址栏。 */
export function parseLocation(hash: string): AppLocation | null {
  if (hash === '#/library') return { view: 'library' }
  if (hash === '#/setup') return { view: 'setup' }
  const match = /^#\/(list|book)\/([^?]+)(?:\?([^?]+))?$/.exec(hash)
  if (!match || !opaqueId.test(match[2])) return null
  const [, view, id, query] = match
  if (view === 'list') return query ? null : { view, id }
  const result: BookLocation = { view: 'book', id }
  if (!query) return result
  for (const part of query.split('&')) {
    const [key, value, extra] = part.split('=')
    if (!value || extra !== undefined) return null
    if (key === 'ch' && !result.ch && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(+value)) result.ch = +value
    else if (key === 'tab' && !result.tab && tabs.includes(value as CompanionTab)) result.tab = value as CompanionTab
    else return null
  }
  return result
}

export function formatLocation(route: AppLocation) {
  if (route.view === 'list') return opaqueId.test(route.id) ? '#/list/' + route.id : '#/library'
  if (route.view !== 'book') return '#/' + route.view
  if (!opaqueId.test(route.id)) return '#/library'
  const query = new URLSearchParams()
  if (route.ch && route.ch > 0 && Number.isSafeInteger(route.ch)) query.set('ch', String(route.ch))
  if (route.tab && tabs.includes(route.tab)) query.set('tab', route.tab)
  return '#/book/' + route.id + (query.size ? '?' + query.toString() : '')
}

export type BookLocator = {
  name: string
  summary: string
  target: string | null
  path: string | null
  catalogId?: string
  local?: boolean
}

const key = (id: string) => 'juhua.location.' + id
export function rememberBook(locator: BookLocator) {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), n => n.toString(16).padStart(2, '0')).join('')
  try { sessionStorage.setItem(key(id), JSON.stringify(locator)) } catch { /* 禁用存储时仍能在当前页面导航 */ }
  return id
}

export function recallBook(id: string): BookLocator | null {
  if (!opaqueId.test(id)) return null
  try {
    const item = JSON.parse(sessionStorage.getItem(key(id)) ?? 'null')
    if (!item || typeof item.name !== 'string' || typeof item.summary !== 'string' ||
        !(item.target === null || typeof item.target === 'string') ||
        !(item.path === null || typeof item.path === 'string')) return null
    return item
  } catch { return null }
}

export function addressChapter(chapters: readonly { id: string }[]) {
  if (typeof history === 'undefined' || !history.state?.restore) return
  const route = parseLocation(location.hash)
  if (route?.view === 'book' && route.ch) return (chapters[route.ch - 1] ?? chapters[0])?.id
}

export const browsingKey = 'juhua.library.browsing.v1'

/** 从工作台主动点回书库时也回到原书单。历史回退则始终以地址为准。 */
export function lastListId(): string | null {
  try {
    const id = JSON.parse(sessionStorage.getItem(browsingKey) ?? 'null')?.listId
    return typeof id === 'string' && opaqueId.test(id) ? id : null
  } catch { return null }
}
