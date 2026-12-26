/** 拖动选区手柄可能只有 selectionchange。立即撤下旧操作，等选区稳定后再读真实端点。 */
export function bindSelectionToolbar(host: HTMLElement, refresh: () => void, clear: () => void) {
  let timer = 0
  let releasing = false
  let scrolling = false
  const hide = () => {
    window.clearTimeout(timer)
    releasing = false
    scrolling = false
    clear()
  }
  const scroll = () => {
    hide()
    // 浏览器可能已把滚动前的 selectionchange 排入下一轮任务。
    scrolling = true
    timer = window.setTimeout(() => { scrolling = false }, 0)
  }
  const release = () => {
    window.clearTimeout(timer)
    scrolling = false
    releasing = true
    timer = window.setTimeout(() => {
      releasing = false
      refresh()
    }, 0)
  }
  const change = (event: Event) => {
    // 输入框也会冒泡同名事件。松手后若已排队读取，保留这次更快的刷新。
    if (event.target !== document || releasing || scrolling) return
    hide()
    // 不能按 document.isCollapsed 丢弃 EPUB 选区，Shadow DOM 端点可能被重定向。
    timer = window.setTimeout(refresh, 60)
  }
  const start = () => {
    hide()
    document.addEventListener('mouseup', release, { once: true })
  }
  host.addEventListener('mousedown', start)
  host.addEventListener('mouseup', release)
  host.addEventListener('keyup', release)
  host.addEventListener('touchend', release)
  document.addEventListener('selectionchange', change)
  window.addEventListener('scroll', scroll, true)
  return () => {
    window.clearTimeout(timer)
    host.removeEventListener('mousedown', start)
    host.removeEventListener('mouseup', release)
    host.removeEventListener('keyup', release)
    host.removeEventListener('touchend', release)
    document.removeEventListener('mouseup', release)
    document.removeEventListener('selectionchange', change)
    window.removeEventListener('scroll', scroll, true)
  }
}
