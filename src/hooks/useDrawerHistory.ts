import { useCallback, useSyncExternalStore, type Dispatch, type SetStateAction } from 'react'
import { parseLocation } from '@/lib/appLocation'

type Drawer = 'chapters' | 'companion' | 'mindmap' | 'preview'
const changed = 'juhua:drawer'
const notify = () => window.dispatchEvent(new Event(changed))
function subscribe(fn: () => void) {
  window.addEventListener(changed, fn)
  window.addEventListener('popstate', fn)
  return () => {
    window.removeEventListener(changed, fn)
    window.removeEventListener('popstate', fn)
  }
}

let parent: string | null = null
/** 抽屉打开后切的章/页签，在退回父记录时要保留。 */
export function popDrawer(previousHash: string) {
  const closing = parent !== null && parent === location.hash
  parent = history.state?.drawer ? history.state.parent : null
  if (closing) {
    const prev = parseLocation(previousHash)
    const current = parseLocation(location.hash)
    if (prev?.view === 'book' && current?.view === 'book' && prev.id === current.id)
      history.replaceState(history.state, '', previousHash)
  }
  return closing || !!parent
}

export function resetDrawer() {
  parent = history.state?.drawer ? history.state.parent : null
  notify()
}

/** 从原文选区临时打开问书。保留上一条抽屉记录，返回时仍然只激活一个抽屉。 */
export function pushSelectionDrawer() {
  const state = history.state
  if (state?.drawer !== 'preview' && state?.drawer !== 'companion') return
  const ticket = crypto.randomUUID()
  history.replaceState({ ...state, sourceReturn: ticket }, '')
  parent = location.hash
  history.pushState({ ...state, sourceReturn: undefined, drawer: 'companion', parent }, '')
  notify()
  return ticket
}

/** 同时只展示一个抽屉；关闭按钮与系统后退消费同一条历史。 */
export function useDrawerHistory(name: Drawer): [boolean, Dispatch<SetStateAction<boolean>>] {
  const isOpen = () => history.state?.drawer === name
  const open = useSyncExternalStore(subscribe, isOpen, () => false)
  const setOpen = useCallback<Dispatch<SetStateAction<boolean>>>(next => {
    const current = history.state?.drawer === name
    const desired = typeof next === 'function' ? next(current) : next
    if (desired === current) return
    if (!desired) {
      history.back()
      return
    }
    const replace = !!history.state?.drawer
    parent = replace ? history.state.parent : location.hash
    const state = { ...history.state, drawer: name, parent, sourceReturn: undefined }
    if (replace) history.replaceState(state, '')
    else history.pushState(state, '')
    notify()
  }, [name])
  return [open, setOpen]
}
