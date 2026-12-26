import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import './style.css'
import i18n from '@/i18n'
import { ChapterSelectionSection } from '@/components/sections/ChapterSelectionSection'
import { LibraryView } from '@/components/library/LibraryView'
import { MarkdownCard } from '@/components/MarkdownCard'
import { useLibraryStore } from '@/services/library/libraryStore'
import { browsingKey } from '@/lib/appLocation'
import type { EpubProcessor } from '@/services/epubProcessor'
import type { PdfProcessor, BookData } from '@/services/pdfProcessor'
import { extractPlainBook } from '@/services/pipeline/extractPlainBook'
import { readPlainText, splitPlainText } from '@/services/pipeline/plainText'
import { safeRunPreflight } from '@/services/preflight/report'
import { safeRunPreflight as previousPreflight } from '@/services/preflight/report.ts?baseline'
import { PreviewPanel } from '@/components/sections/PreviewPanel'
import { searchBook } from '@/services/search/search'
import { revealSummaryHit } from '@/components/workspace/bookSearchReveal'

const box = document.querySelector('main')!
const root = createRoot(box)
const noop = () => {}
const now = () => performance.now()
const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve))
async function until(check: () => unknown, label: string) {
  const started = now()
  while (!check()) {
    if (now() - started > 20000) throw Error('超时 ' + label)
    await frame()
  }
}
const cards = Array.from({ length: 12 }, (_, i) => ({
  id: String(i), title: '图表' + i, index: i, content: '',
  markdownContent: '第' + i + '组\n\n```mermaid\nflowchart LR\n A[输入' + i + '] --> B[处理] --> C[结果]\n```',
}))
const entries = Object.fromEntries(Array.from({ length: 650 }, (_, i) => {
  const path = '/书库/' + i + '.epub'
  return [path, { path, title: '书目' + i, size: 50000, mtime: '', status: 'unprocessed',
    updatedAt: i, stale: false, missingScans: 0 }]
}))

async function lateHit() {
  const summary = '末章的未渲染命中'
  const result = searchBook({ query: '未渲染命中', summaryChapters: [{ id: 'late', title: '末章', summary }],
    sources: null, notes: [], ignorePunct: false, scopes: { summary: true, source: false, note: false } })
  const found = revealSummaryHit(result.scopes[0].groups[0].hits[0])
  await frame()
  root.render(<><div style={{ height: '200vh' }} /><MarkdownCard id="late" title="末章"
    content="" markdownContent={summary} index={12} /></>)
  if (!await found) throw Error('未渲染命中无法定位')
  await until(() => {
    const y = document.querySelector('#chapter-summary-late p')?.getBoundingClientRect().top
    return y !== undefined && y >= 0 && y < innerHeight && CSS.highlights.has('book-search')
  }, '末章命中进入视口并高亮')
}

async function previewPdf(book: BookData) {
  const doc = book.pdfDocument!
  const get = doc.getPage.bind(doc)
  const canvases = new Set<HTMLCanvasElement>()
  const live = () => [...canvases].filter(c => c.width && c.height).length
  let peak = 0
  const seen = new WeakSet()
  doc.getPage = async n => {
    const page = await get(n)
    if (!seen.has(page)) {
      seen.add(page)
      const render = page.render.bind(page)
      page.render = params => {
        canvases.add(params.canvas!)
        peak = Math.max(peak, live())
        return render(params)
      }
    }
    return page
  }
  root.render(<PreviewPanel title="PDF" bookData={book} fileName="book.pdf" variant="dock"
    chapter={{ id: 'p', title: '测试', content: '', startPage: 90, endPage: 100 }}
    onClose={noop} fontSize={16} isFullscreen={false} onIncreaseFontSize={noop}
    onDecreaseFontSize={noop} onToggleFullscreen={noop} />)
  await until(() => box.querySelector('[data-pdf-text-layer]')?.textContent?.includes('Fixture page 90') && live() >= 2, 'PDF 页及预取')
  flushSync(() => root.render(null))
  await until(() => !live(), 'PDF 画布释放')
  return peak
}

async function benchmark(kind: 'md' | 'epub' | 'pdf' | 'library' | 'charts', before: boolean) {
  const file = kind === 'library' || kind === 'charts' ? null :
    new File([await (await fetch('/book.' + kind)).blob()], 'book.' + kind)
  const metrics: Record<string, number> = {}
  let processor: PdfProcessor | EpubProcessor | undefined
  let pdf: BookData | undefined
  let action = false
  const act = () => { action = true }
  let selector = '#chapter-list [role=checkbox]'
  if (kind === 'library') {
    sessionStorage.setItem(browsingKey, JSON.stringify({ expanded: true, shownCount: 650, sort: 'name' }))
    useLibraryStore.setState({ index: { schemaVersion: 1, updatedAt: 0, entries },
      catalogLoaded: true, loadCatalog: async () => {}, loadMirror: async () => {} })
  }
  box.scrollTop = 0
  await frame()
  await frame()
  const tasks: PerformanceEntry[] = []
  const observer = new PerformanceObserver(list => tasks.push(...list.getEntries()))
  observer.observe({ type: 'longtask' })
  const start = now()
  let processed = start
  if (file) {
    metrics.bytes = file.size
    let chapters
    let plain
    if (kind === 'md') {
      if (before) {
        const text = await readPlainText(file)
        if (!text.trim()) throw Error('空书')
        chapters = splitPlainText(text, 'book')
      } else {
        plain = await extractPlainBook(file, new AbortController().signal)
        chapters = plain.chapters
      }
      if (chapters.length !== 1000) throw Error('Markdown 章数')
    } else if (kind === 'epub') {
      const { EpubProcessor } = await import('@/services/epubProcessor')
      processor = new EpubProcessor()
      processor.configureExtractionVersion(2)
      chapters = (await processor.extractBookData(file, false, false, 0, 'auto', 'epub-toc', 1)).chapters
      if (chapters.length !== 160) throw Error('EPUB 章数 ' + chapters.length)
    } else {
      const { PdfProcessor } = await import('@/services/pdfProcessor')
      processor = new PdfProcessor()
      const book = await processor.extractBookData(file, false, false, 0, 'auto', 'normal', 1, { extractionVersion: 2 })
      pdf = book
      if (pdf.totalPages !== 100 || pdf.pdfReadReport?.failedPages.length) throw Error('PDF 提取不完整')
      chapters = book.chapters
    }
    const parsed = now()
    const stats = pdf?.pdfReadReport
    const preflight = before ? previousPreflight : safeRunPreflight
    const report = plain ? plain.report : preflight({ chapters, format: kind === 'md' ? 'text' : pdf ? 'pdf' : 'epub',
      pdf: stats && { totalPages: stats.totalPages, textPages: stats.textPages.length, emptyPages: stats.emptyPages.length } })
    processed = now()
    if (!report) throw Error('预检失败')
    Object.assign(metrics, { chapters: chapters.length, parse: plain?.parseMs ?? parsed - start,
      preflight: plain?.preflightMs ?? processed - parsed, extraction: processed - start })
    root.render(<ChapterSelectionSection extractedChapters={chapters} selectedChapters={new Set(chapters.map(c => c.id))}
      bookData={{ title: '大书', author: '' }} customPrompt="" processing={false} extractingChapters={false}
      preflight={{ report, failed: false }} onChapterSelect={act} onSelectAll={noop} onSetSelection={noop}
      onCustomPromptChange={noop} onViewChapterContent={noop} onStartProcessing={noop} />)
  } else if (kind === 'library') {
    selector = '[data-book-card]'
    root.render(<LibraryView onOpenBook={act} />)
    await until(() => box.querySelectorAll(selector).length === 650, '650 本')
  } else {
    selector = '[data-slot=chapter-heading] button[aria-expanded]'
    root.render(<>{cards.map(c => <MarkdownCard key={c.id} {...c} />)}</>)
  }
  await until(() => box.querySelector<HTMLButtonElement>(selector)?.offsetWidth, selector)
  await frame()
  metrics.ready = now() - start
  const finish = async () => {
    if (kind !== 'charts' && !action) throw Error('键盘操作未触发回调')
    if (kind === 'charts') {
      if (box.querySelector(selector)?.getAttribute('aria-expanded') !== 'false') throw Error('键盘未收起')
      await until(() => box.querySelectorAll('[data-slot=mermaid] img').length === 11, '11 图与一张已折叠卡片')
      metrics.chartsReady = now() - start
    }
    const scroller = box.querySelector<HTMLElement>('#chapter-list') ?? box
    const dist = scroller.scrollHeight - scroller.clientHeight
    if (kind !== 'pdf' && dist <= 0) throw Error(kind + ' 缺少滚动空间')
    const frames = []
    let prev = await frame()
    const scrollStart = now()
    for (let i = 1; i <= 30; i++) {
      scroller.scrollTop = dist * i / 30
      const t = await frame()
      frames.push(t - prev)
      prev = t
    }
    const end = now()
    await frame()
    tasks.push(...observer.takeRecords())
    observer.disconnect()
    const max = (from: number, to: number) => Math.max(0, ...tasks.map(t =>
      Math.min(t.startTime + t.duration, to) - Math.max(t.startTime, from)))
    if (kind === 'charts') await lateHit()
    const peak = pdf ? await previewPdf(pdf) : box.querySelectorAll('canvas').length
    flushSync(() => root.render(null))
    await processor?.destroy()
    return { ...metrics, peak, ...(file ? { extractionBlock: max(start, processed) } : {}),
      renderBlock: max(processed, scrollStart), scrollPixels: dist, scrollBlock: max(scrollStart, end),
      scrollTasks: tasks.filter(t => t.startTime >= scrollStart && t.startTime < end).length,
      slowFrames: frames.filter(t => t > 34).length, maxFrame: Math.max(...frames) }
  }
  Object.assign(window, { finish })
  return { selector, key: file ? 'Space' : 'Enter', metrics }
}

void i18n.changeLanguage('zh').then(() => Object.assign(window, {
  benchmark, verify: async () => (await import('./verify')).verify(previousPreflight),
}))
