import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { parseLocation, formatLocation, rememberBook, recallBook, lastListId, type AppLocation, type BookLocation, type BookLocator } from '@/lib/appLocation'
import { confirmAction } from '@/lib/confirmAction'
import { currentDavTarget } from '@/services/runRecovery/open'
import { readRun } from '@/services/runRecovery/store'
import { webdavTargetToken } from '@/services/webdavProxyUtils'
import { cloudCacheService } from '@/services/cloudCacheService'
import { bookIdOf } from '@/services/library/bookId'
import { useReadingFocusStore } from '@/stores/readingFocus'
import { useConfigStore } from '@/stores/configStore'
import { useCollectionsStore } from '@/stores/collections'
import { popDrawer, resetDrawer } from './useDrawerHistory'
import type { useBookProcessing } from './useBookProcessing'

type Book = ReturnType<typeof useBookProcessing>
type Config = Exclude<AppLocation, BookLocation>
type Options = { book: Book; onRestore: () => void }
const home = (): Config => ({ view: useConfigStore.getState().webdavConfig.enabled ? 'library' : 'setup' })

export function locateBook(name: string, path: string | null, target: string | null, catalogId?: string): BookLocator {
  return { name, path, target, catalogId: catalogId ?? bookIdOf(path ?? name), summary: cloudCacheService.getCacheFileName(name) }
}

export function useBookNavigation(options: Options) {
  const { book } = options
  const live = useRef(options)
  useLayoutEffect(() => { live.current = options })
  const [step, setStep] = useState(1)
  const [config, setConfig] = useState<Config>(home)
  const [restoring, setRestoring] = useState(false)
  const [restoredView, setRestoredView] = useState(false)
  const active = useRef<BookLocation | null>(null)
  const currentHash = useRef(location.hash)
  const request = useRef(0)
  const invalidate = useCallback(() => ++request.current, [])
  const enabled = useConfigStore(s => s.webdavConfig.enabled)
  const tab = useReadingFocusStore(s => s.companionTab)

  // 任何新意图（包括浏览器后退）都作废旧的异步打开；不推进处理流程的代次。
  const begin = useCallback(() => {
    const id = invalidate()
    setRestoring(false)
    return () => request.current === id
  }, [invalidate])
  const confirmSwitch = useCallback(async () => {
    const b = live.current.book
    if (!b.processing && !b.regen.running && !b.stepRunning && !b.chartsGenerating) return true
    return confirmAction({
      title: '停止当前任务并打开另一本书？',
      description: '换书会停止当前任务，已完成的章节会保留。',
      action: '停止并换书',
    })
  }, [])

  const write = useCallback((route: AppLocation, replace = false, intent: 'open' | 'return' | 'restore' = 'open') => {
    // 点击「处理」切回当前书时保留阅读位置，只有历史恢复才需要禁止自动学习。
    const restore = intent !== 'open'
    const hash = formatLocation(route)
    currentHash.current = hash
    if (restore && replace && location.hash === hash && history.state?.drawer)
      history.replaceState({ ...history.state, restore }, '', hash)
    else if (replace || location.hash === hash || history.state?.drawer)
      history.replaceState({ restore }, '', hash)
    else history.pushState({ restore }, '', hash)
    resetDrawer()
    if (route.view === 'book') {
      setRestoredView(intent === 'restore' && !live.current.book.processing)
      active.current = route
      setStep(2)
    } else {
      setConfig(route)
      setStep(1)
      window.dispatchEvent(new Event('juhua:library-view'))
    }
  }, [])

  const open = useCallback((info?: BookLocator) => {
    const b = live.current.book
    if (!info && active.current) {
      write(active.current, false, 'return')
      return
    }
    const locator = info ?? {
      ...locateBook(b.file?.name ?? '', b.dav?.path ?? null, b.dav?.target ?? (home().view === 'library' ? currentDavTarget() : null)),
      local: !b.dav,
    }
    write({ view: 'book', id: rememberBook(locator) })
  }, [write])
  const forget = useCallback(() => { active.current = null }, [])
  const setup = useCallback(() => write({ view: 'setup' }), [write])
  const startRun = useCallback(() => {
    begin()
    const current = active.current
    if (current) write({ view: 'book', id: current.id }, parseLocation(location.hash)?.view === 'book')
    else open()
  }, [begin, open, write])

  const restore = useCallback(async () => {
    const isCurrent = begin()
    const route = parseLocation(location.hash)
    const fallback = (message?: string) => {
      if (!isCurrent()) return
      setRestoring(false)
      write(home(), true)
      if (message) toast.info(message)
    }
    if (!route) return fallback()
    if (route.view !== 'book') {
      if (route.view === 'list' && !Object.hasOwn(useCollectionsStore.getState().doc.lists, route.id)) {
        window.dispatchEvent(new Event('juhua:clear-library'))
        return fallback()
      }
      write(route.view === 'setup' ? route : home().view === 'setup' ? home() : route, true)
      return
    }
    // 原文预览内容只存在于内存。刷新不能用 back() 关闭已丢失的抽屉，否则会打断本次恢复。
    if (history.state?.drawer === 'preview' && !live.current.book.rightPanelContent) {
      history.replaceState({ running: history.state.running }, '')
      resetDrawer()
    }
    const show = () => {
      if (route.tab) useReadingFocusStore.getState().setCompanionTab(route.tab)
      setRestoring(false)
      write(route, true, 'restore')
    }
    if (active.current?.id === route.id) {
      show()
      return
    }
    // 处理中刷新优先显示首页的继续处理入口，不能被旧的同名云端结果遮掉。
    if (history.state?.running) return fallback('上次处理尚未完成，请核对后继续处理。')
    const info = recallBook(route.id)
    if (!info || info.summary !== cloudCacheService.getCacheFileName(info.name)) return fallback()
    const localMessage = '本地文件没有可恢复的云端结果，请重新选择文件。'
    if (!info.target || !info.name) return fallback(localMessage)
    const targetChanged = () => home().view !== 'library' || info.target !== currentDavTarget()
    const changedMessage = 'WebDAV 同步目录已改变，请重新选书。'
    if (targetChanged()) return fallback(changedMessage)
    const interrupted = await readRun().catch(() => null)
    if (!isCurrent()) return
    if (interrupted?.fileName === info.name) {
      const source = interrupted.source
      if (source.kind === 'local' ? info.local : source.path === info.path && source.targetToken === await webdavTargetToken(info.target))
        return fallback('上次处理尚未完成，请核对后继续处理。')
    }
    if (!isCurrent()) return
    if (!await confirmSwitch()) return fallback()
    if (!isCurrent()) return
    if (targetChanged()) return fallback(changedMessage)
    setRestoring(true)
    setStep(1)
    let error = ''
    const { loadCloudCacheByFileName, fetchSource } = live.current.book
    const ok = await loadCloudCacheByFileName(info.name, {
      idPrefix: 'cloud',
      isCurrent: () => isCurrent() && !targetChanged(),
      onError: key => { error = key },
    })
    if (!isCurrent()) return
    if (targetChanged()) return fallback(changedMessage)
    if (!ok) {
      if (error === 'history.cacheNotFound') return fallback(info.local ? localMessage : '找不到这本书的云端摘要，请在书库重新选择。')
      if (error === 'history.cacheParseError') return fallback('云端摘要无法解析，请在书库重新选择。')
      return fallback('未能读取云端结果，请检查网络和 WebDAV 连接后重试。')
    }
    live.current.onRestore()
    show()
    void fetchSource(info.path, true, false, info.target)
  }, [begin, confirmSwitch, write])

  useEffect(() => {
    const previous = history.scrollRestoration
    history.scrollRestoration = 'manual'
    const onPop = () => {
      const drawer = popDrawer(currentHash.current)
      const route = parseLocation(location.hash)
      if (drawer && route?.view === 'book' && route.id === active.current?.id) return
      if (drawer && location.hash === currentHash.current) return
      void restore()
    }
    const onList = (event: Event) => {
      const { id, replace } = (event as CustomEvent).detail
      begin()
      write(id ? { view: 'list', id } : { view: 'library' }, replace)
    }
    window.addEventListener('popstate', onPop)
    window.addEventListener('juhua:choose-list', onList)
    // AuthGate 只在登录并载入共享状态后挂载应用。
    void restore()
    return () => {
      invalidate()
      history.scrollRestoration = previous
      window.removeEventListener('popstate', onPop)
      window.removeEventListener('juhua:choose-list', onList)
    }
  }, [begin, restore, write, invalidate])

  useEffect(() => {
    if (!enabled && step === 1 && config.view !== 'setup') write(home(), true)
  }, [enabled, step, config, write])

  const viewing = book.bookSummary ? book.currentViewingChapterSummary : book.currentViewingChapter
  const chapters = book.bookSummary?.chapters ?? book.bookMindMap?.chapters
  const { expandedChapters, setCurrentViewingChapterSummary } = book
  useEffect(() => {
    // 首次加载时正文可能还在 Suspense 内，滚动监听首次测量拿不到章节。
    // 以工作台实际展开的章初始化阅读位置，地址、续读点或用户跳转已选章时不抢位置。
    if (step !== 2 || !book.bookSummary || book.processing || viewing || active.current?.ch || expandedChapters.size !== 1) return
    const first = book.bookSummary.chapters.find(c => expandedChapters.has(c.id))
    if (first) setCurrentViewingChapterSummary(previous => previous || first.id)
  }, [step, book.bookSummary, book.processing, viewing, expandedChapters, setCurrentViewingChapterSummary])
  useEffect(() => {
    const current = active.current
    if (!current || step !== 2 || restoring) return
    const index = chapters?.findIndex(c => c.id === viewing) ?? -1
    // 读入到工作台挂载之间 viewing 尚未建立，保留地址给断点续读逻辑。
    const route: BookLocation = { ...current, ch: index < 0 ? current.ch : index + 1, tab }
    const hash = formatLocation(route)
    if (location.hash !== currentHash.current || (hash === location.hash && history.state?.running === book.processing)) return
    active.current = route
    currentHash.current = hash
    history.replaceState({ ...history.state, running: book.processing }, '', hash)
  }, [step, restoring, viewing, chapters, tab, book.processing])

  const setConfigSection = useCallback((section: 'library' | 'process') => {
    begin()
    const id = lastListId()
    if (section === 'process') setup()
    else if (id && enabled && Object.hasOwn(useCollectionsStore.getState().doc.lists, id)) write({ view: 'list', id })
    else write(home())
  }, [begin, enabled, setup, write])
  const setCurrentStepIndex = useCallback((next: number) => {
    begin()
    if (next === 2) open()
    // StageNav 先选目标分段再 toggle，避免写入第二条历史。
    else if (parseLocation(location.hash)?.view === 'book') write(config)
  }, [begin, config, open, write])
  return {
    currentStepIndex: step, setCurrentStepIndex, setConfigSection,
    configSection: config.view === 'setup' ? 'process' as const : 'library' as const,
    begin, confirmSwitch, open, startRun, forget, setup, restoring, restoredView,
  }
}
