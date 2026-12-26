import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { browsingKey as key, lastListId, parseLocation } from '@/lib/appLocation'
import type { LibraryFilter, LibrarySort } from '@/services/library/libraryIndex'
import type { GroupBy } from '@/services/library/libraryOrganize'
import type { CollectionsDoc } from '@/services/library/collections'

interface Browsing {
  query: string
  filter: LibraryFilter
  sort: LibrarySort
  group: GroupBy
  category: string | null
  tag: string | null
  expanded: boolean
  shownCount: number
}
const defaults: Browsing = {
  query: '', filter: 'all', sort: 'recent', group: 'none', category: null, tag: null, expanded: false, shownCount: 24,
}
const choose = <T extends string>(value: T, allowed: readonly T[], fallback: T) => allowed.includes(value) ? value : fallback
function read() {
  try {
    const s = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (!s) return defaults
    return {
      query: typeof s.query === 'string' ? s.query : '',
      filter: choose<LibraryFilter>(s.filter, ['all', 'done', 'todo'], 'all'),
      sort: choose<LibrarySort>(s.sort, ['recent', 'name', 'author', 'status', 'size', 'modified', 'progress', 'year'], 'recent'),
      group: choose<GroupBy>(s.group, ['none', 'status', 'format', 'author', 'folder', 'category', 'year', 'publisher', 'tag'], 'none'),
      category: typeof s.category === 'string' ? s.category : null,
      tag: typeof s.tag === 'string' ? s.tag : null,
      expanded: s.expanded === true,
      shownCount: Number.isSafeInteger(s.shownCount) && s.shownCount > 0 ? s.shownCount : defaults.shownCount,
    }
  } catch { return defaults }
}
function listFromAddress() {
  const route = parseLocation(location.hash)
  return route?.view === 'list' ? route.id : null
}

export function useLibraryBrowsing(doc: CollectionsDoc, ready: boolean) {
  const sectionRef = useRef<HTMLElement>(null)
  // 只在应用导航内保存浏览状态，嵌入式独立书架不与主书库互相覆盖。
  const [state, setState] = useState<Browsing>(() => {
    const last = lastListId()
    if (last && !Object.hasOwn(doc.lists, last)) return defaults
    return parseLocation(location.hash) ? read() : defaults
  })
  const [listId, setList] = useState(listFromAddress)
  const setListId = (id: string | null, replace = false) => {
    setList(id)
    window.dispatchEvent(new CustomEvent('juhua:choose-list', { detail: { id, replace } }))
  }
  useEffect(() => {
    const sync = () => setList(listFromAddress())
    const clear = () => setState(defaults)
    window.addEventListener('juhua:library-view', sync)
    window.addEventListener('juhua:clear-library', clear)
    return () => {
      window.removeEventListener('juhua:library-view', sync)
      window.removeEventListener('juhua:clear-library', clear)
    }
  }, [])
  useEffect(() => {
    if ((state.tag && !Object.hasOwn(doc.tags, state.tag)) || (listId && !Object.hasOwn(doc.lists, listId))) {
      setState(defaults)
      if (listId) setListId(null, true)
    }
  }, [doc, listId, state.tag])
  useLayoutEffect(() => {
    const route = parseLocation(location.hash)
    if (route?.view !== 'library' && route?.view !== 'list') return
    try { sessionStorage.setItem(key, JSON.stringify({ ...state, listId })) } catch { /* 禁用存储时只用内存 */ }
  }, [state, listId])
  useLayoutEffect(() => {
    const box = sectionRef.current?.closest<HTMLElement>('.scroll-container')
    const route = parseLocation(location.hash)
    if (!ready || !box || (route?.view !== 'library' && route?.view !== 'list')) return
    const scrollKey = key + '.scroll.' + (listId ?? 'library')
    const save = () => {
      try { sessionStorage.setItem(scrollKey, String(box.scrollTop)) } catch { /* 可选偏好 */ }
    }
    let top = 0
    try { top = Number(sessionStorage.getItem(scrollKey)) } catch { /* 可选偏好 */ }
    if (Number.isFinite(top)) box.scrollTop = top
    box.addEventListener('scroll', save, { passive: true })
    window.addEventListener('pagehide', save)
    return () => {
      box.removeEventListener('scroll', save)
      window.removeEventListener('pagehide', save)
    }
  }, [listId, ready])
  const update = (change: Partial<Browsing>) => setState(prev => ({ ...prev, shownCount: defaults.shownCount, ...change }))
  return {
    ...state, listId, setListId, sectionRef,
    setQuery: (query: string) => update({ query }),
    setFilter: (filter: LibraryFilter) => update({ filter }),
    setSort: (sort: LibrarySort) => update({ sort }),
    setGroup: (group: GroupBy) => update({ group }),
    setCategory: (category: string | null) => update({ category }),
    setTag: (tag: string | null) => update({ tag }),
    setExpanded: (expanded: boolean) => update({ expanded }),
    showMore: () => update({ shownCount: state.shownCount + 48 }),
    clear: () => setState(defaults),
  }
}
