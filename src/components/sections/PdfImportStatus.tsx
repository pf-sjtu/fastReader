import { useEffect, useState } from 'react'
import type { PdfImportState } from '@/hooks/useBookFile'
import { isScannedPdf } from '@/services/ocr/scanned'

function pageRanges(pages: number[]): string {
  const ranges: string[] = []
  for (let index = 0; index < pages.length; index++) {
    const start = pages[index]
    while (pages[index + 1] === pages[index] + 1) index++
    ranges.push(start === pages[index] ? String(start) : `${start}–${pages[index]}`)
  }
  return ranges.join(', ')
}

/** ocrEntry：识别入口已显示在下方时，不再把扫描件当错误报 */
export function PdfImportStatus({ state, chinese, ocrEntry }: { state: PdfImportState; chinese?: boolean; ocrEntry?: boolean }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (state.status !== 'reading') return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [state.status])

  const { progress, report } = state
  const elapsed = Math.max(0, Math.floor(((state.endedAt ?? now) - state.startedAt) / 1000))
  const phases = chinese
    ? { opening: '正在打开 PDF', outline: '正在读取 PDF 目录', reading: '正在读取页面文本', grouping: '正在整理章节' }
    : { opening: 'Opening PDF', outline: 'Reading the PDF outline', reading: 'Reading page text', grouping: 'Grouping chapters' }
  const outcomes = chinese
    ? { done: 'PDF 读取完成', failed: 'PDF 读取失败', cancelled: 'PDF 读取已停止' }
    : { done: 'PDF reading complete', failed: 'PDF reading failed', cancelled: 'PDF reading stopped' }
  const title = state.status === 'reading' ? phases[progress?.phase ?? 'opening'] : outcomes[state.status]
  const labels = chinese ? ['有文本', '无可提取文本', '读取失败', '未读取'] : ['With text', 'No extractable text', 'Failed', 'Skipped']
  const categories = report ? [report.textPages, report.emptyPages, report.failedPages, report.skippedPages] : null

  return (
    <div className="space-y-1 text-sm">
      <p><span role="status">{title}</span>{progress && (chinese
        ? ` · 已尝试 ${progress.attemptedPages}/${progress.totalPages} 页`
        : ` · ${progress.attemptedPages}/${progress.totalPages} pages attempted`)}</p>
      <p className="t-note text-muted-foreground">{chinese ? `耗时 ${elapsed} 秒` : `Elapsed ${elapsed}s`}</p>
      {state.status === 'failed' && !(ocrEntry && isScannedPdf(state)) && (
        <p className="text-destructive">
          {report?.failedPages.length
            ? (chinese ? '有页面读取失败。重试会重新读取整份 PDF。' : 'Some pages failed to load. Retrying reads the entire PDF again.')
            : report && !report.textPages.length
              ? (chinese ? 'PDF 没有可提取文本。如果文件是扫描件，请先进行文字识别（OCR）。' : 'The PDF has no extractable text. If it is a scan, run optical character recognition (OCR) first.')
              : state.error}
        </p>
      )}
      {categories && (
        <details>
          <summary className="cursor-pointer">
            {categories.map((pages, index) => `${labels[index]} ${pages.length}`).join(' · ')}
          </summary>
          <ul className="space-y-1 break-words t-note text-muted-foreground">
            {categories.map((pages, index) => pages.length > 0 && (
              <li key={labels[index]}>{labels[index]} · {pageRanges(pages)}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
