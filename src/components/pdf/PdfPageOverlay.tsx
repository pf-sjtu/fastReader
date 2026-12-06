import { useCallback, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { RenderedPage } from '@/services/pdfProcessor'
import { PdfTextLayer, type PageHighlight } from './PdfTextLayer'
import { pageHasText } from './pageText'

interface Props {
  page: RenderedPage
  highlight?: PageHighlight
  /** 高亮请求已处理（命中或落空），父组件据此清掉待处理的高亮 */
  onHighlightDone: () => void
}

/**
 * 画布上方的文本层 + 高亮落空时的提示。必须放在与画布同一个 `relative` 容器里，
 * 且按「章 + 页」做 key：翻页即卸载，旧页文本层随之 cancel 并移除（任一时刻最多一个）。
 */
export function PdfPageOverlay({ page, highlight, onHighlightDone }: Props) {
  const { t } = useTranslation()
  const hasText = pageHasText(page)

  const onResult = useCallback(
    (_nonce: number, found: boolean) => {
      if (!found) toast.info(t('pdfTextLayer.pageOnly'))
      onHighlightDone()
    },
    [t, onHighlightDone]
  )

  // 图片页没有文本层，高亮请求直接落空：只定位到页
  useEffect(() => {
    if (!highlight || !page.canvas || hasText) return
    toast.info(t('pdfTextLayer.pageOnly'))
    onHighlightDone()
  }, [highlight, page.canvas, hasText, t, onHighlightDone])

  if (!page.canvas || !page.pdfText || !page.viewport || !hasText) return null
  return (
    <PdfTextLayer
      textContent={page.pdfText}
      viewport={page.viewport}
      canvas={page.canvas}
      highlight={highlight}
      onHighlightResult={onResult}
    />
  )
}
