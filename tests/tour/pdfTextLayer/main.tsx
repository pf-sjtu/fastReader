import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@/index.css'
import i18n from '@/i18n'
import type { BookData } from '@/services/pdfProcessor'
import { ExtractionVersionDialog } from '@/components/sections/ExtractionVersionDialog'
import { useSourceReader } from '@/hooks/useSourceReader'
import { searchBook, locatorOfHit } from '@/services/search/search'
import { PreviewPanel } from '@/components/sections/PreviewPanel'
import { Toaster } from 'sonner'

const chapter = {
  id: 'chapter-1', title: '第一章', startPage: 1, endPage: 100,
  content: 'The quick brown fox jumps over the lazy dog\n\nPack my box with five dozen liquor jugs.\n\nFixture page 10',
  paragraphPages: [1, 1, 10],
}

export function Demo({ book }: { book: BookData }) {
  const [open, setOpen] = useState(false)
  const [dialog, setDialog] = useState(false)
  const { jumpToSource, jumpTarget } = useSourceReader({
    results: [], extractedChapters: [chapter], sourceState: { status: 'ready' }, openChapter: () => setOpen(true),
  })
  const jump = (n: number, quote = '') => jumpToSource({
    chapter: chapter.id, unit: 'page', block: n - 1, prefix: '', suffix: '', quote,
  })
  const search = () => {
    const { scopes } = searchBook({
      query: '10', ignorePunct: false, scopes: { source: true, summary: false, note: false },
      sources: { chapters: [chapter] }, summaryChapters: [], notes: [],
    })
    jumpToSource(locatorOfHit(scopes[0].groups[0].hits[0]))
  }
  return <>
    <button onClick={() => jump(90)}>直达九十</button>
    <button onClick={search}>搜索第十页</button>
    <button onClick={() => jump(1)}>首页</button>
    <button onClick={() => jump(1, 'runs across two separate')}>跨行</button>
    <button onClick={() => jump(1, 'absent material')}>落空</button>
    <button onClick={() => jump(3)}>大页</button>
    <button onClick={() => setOpen(false)}>收起</button>
    <button onClick={() => setDialog(true)}>版本</button>
    <button onClick={() => document.documentElement.classList.toggle('dark')}>明暗</button>
    {open && <section id="panel">
      <PreviewPanel title={chapter.title} chapter={chapter} bookData={book} fileName="fixture.pdf"
        variant="dock" onClose={() => setOpen(false)} jumpTarget={jumpTarget}
        fontSize={16} isFullscreen={false} onIncreaseFontSize={() => {}} onDecreaseFontSize={() => {}} onToggleFullscreen={() => {}} />
    </section>}
    <ExtractionVersionDialog open={dialog} onOpenChange={setDialog} format="pdf" contents={[chapter.content]}
      model={undefined} onKeep={() => setDialog(false)} onUpgrade={() => setDialog(false)} />
    <Toaster />
  </>
}

async function start() {
  await i18n.changeLanguage('zh')
  const buffer = await (await fetch('/fixture.pdf')).arrayBuffer()
  const { PdfProcessor } = await import('@/services/pdfProcessor')
  const book = await new PdfProcessor().parsePdf(new File([buffer], 'fixture.pdf'))
  const doc = book.pdfDocument!
  const get = doc.getPage.bind(doc)
  const seen = new WeakSet()
  const canvases = new Set<HTMLCanvasElement>()
  const metrics = { requests: [] as number[], renders: [] as number[], peak: 0, first: [] as number[],
    shown: 0, selectable: -1, peakLayers: 0, live: () => [...canvases].filter(c => c.width && c.height).length }
  Object.assign(window, { metrics })
  doc.getPage = async (n) => {
    metrics.requests.push(n)
    const page = await get(n)
    if (!seen.has(page)) {
      seen.add(page)
      const render = page.render.bind(page)
      page.render = (params) => {
        metrics.renders.push(n)
        const canvas = params.canvas!
        canvas.dataset.page = String(n)
        canvases.add(canvas)
        metrics.peak = Math.max(metrics.peak, metrics.live())
        return render(params)
      }
    }
    return page
  }
  new MutationObserver(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#panel canvas')
    if (canvas && !metrics.first.length) metrics.first = [...metrics.requests]
    const layers = document.querySelectorAll('[data-pdf-text-layer]')
    metrics.peakLayers = Math.max(metrics.peakLayers, layers.length)
    if (canvas?.dataset.page !== '3' || metrics.selectable >= 0) return
    if (!metrics.shown) metrics.shown = performance.now()
    if (!layers[0]?.querySelector('.endOfContent')) return
    const span = layers[0].querySelector('span')!
    const range = document.createRange()
    range.selectNodeContents(span)
    const selection = getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    if (range.getBoundingClientRect().width > 0 && selection.toString().trim() === 'w0000') {
      metrics.selectable = performance.now() - metrics.shown
    }
    selection.removeAllRanges()
  }).observe(document.body, { childList: true, subtree: true })
  createRoot(document.getElementById('root')!).render(<Demo book={book} />)
}
void start()
