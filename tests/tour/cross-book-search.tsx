/**
 * pnpm exec vite --host 127.0.0.1 后打开 /tests/tour/cross-book-search.html。
 * 等状态变为「646 本合成书已就绪」，在浏览器执行 window.runCrossBookBenchmark()。
 */
import '@/index.css'
import '@/i18n'
import { createRoot } from 'react-dom/client'
import { CrossBookPanel } from '@/components/library/CrossBookPanel'
import { libraryScopeOf } from '@/services/library/libraryIO'
import { changeBook, changeNotes, markIndexBuilt } from '@/services/crossBook/store'
import { useWebDAVStore } from '@/stores/webdav'
import { syntheticShelf, SYNTHETIC_QUERIES } from '../fixtures/cross-book-search/synthetic'

const root = document.querySelector<HTMLElement>('#root')!
root.textContent = '正在生成 646 本合成书…'
const blocked: string[] = []
const fetchOriginal = window.fetch.bind(window)
window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), location.href)
  if (url.pathname.startsWith('/api/dav') || url.pathname.startsWith('/api/ai')) {
    blocked.push(url.pathname)
    return Promise.reject(new Error('离线验收：拒绝外部请求'))
  }
  return fetchOriginal(input, init)
}

async function init() {
  const cfg = {
    ...useWebDAVStore.getState().webdavConfig, enabled: true,
    serverUrl: 'https://synthetic.invalid', username: 'benchmark', syncPath: '/synthetic',
  }
  useWebDAVStore.setState({ webdavConfig: cfg })
  const { scopeKey } = libraryScopeOf(cfg)
  const data = syntheticShelf()
  await Promise.all([
    ...data.books.map((book) => changeBook(scopeKey, book.id, () => book)),
    ...data.notes.map((note) => changeNotes(scopeKey, note.id, () => note)),
  ])
  await markIndexBuilt(scopeKey)
  createRoot(root).render(
    <div className="space-y-2 p-4">
      <p role="status">646 本合成书已就绪</p>
      <CrossBookPanel processed={data.books.map((book) => book.id)} onOpenBook={async () => false} />
    </div>,
  )
}
void init()

async function until<T>(check: () => T | null | undefined): Promise<T> {
  const timeout = performance.now() + 10_000
  while (performance.now() < timeout) {
    const result = check()
    if (result != null) return result
    await new Promise((resolve) => setTimeout(resolve, 4))
  }
  throw new Error('验收条件超时')
}

async function runCrossBookBenchmark() {
  const open = await until(() => root.querySelector<HTMLButtonElement>('button'))
  if (!document.querySelector('[role=dialog]')) open.click()
  const input = await until(() => document.querySelector<HTMLInputElement>('[role=dialog] input[type=text], [role=dialog] input:not([type])'))
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  const send = (query: string) => {
    setValue.call(input, query)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const durations: number[] = []
  for (const query of SYNTHETIC_QUERIES) {
    send('')
    await until(() => document.querySelector('[role=dialog] mark') ? null : true)
    const start = performance.now()
    send(query)
    const rendered = await until(() => {
      const dialog = document.querySelector('[role=dialog]')
      return dialog?.querySelector('mark') || (dialog?.textContent?.match(/没有找到匹配结果|No matches found/) ? dialog : null)
    })
    rendered.getBoundingClientRect()
    durations.push(performance.now() - start)
  }
  const sorted = durations.toSorted((a, b) => a - b)
  const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1]
  const evidence = { viewport: [innerWidth, innerHeight], p95, durations, blocked, averageSummaryBytes: 80_000 }
  if (p95 > 800 || blocked.length) throw new Error(JSON.stringify(evidence))
  return evidence
}
Object.assign(window, { runCrossBookBenchmark })
