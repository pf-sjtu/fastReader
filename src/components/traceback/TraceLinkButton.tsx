import type { ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { ScrollText } from 'lucide-react'

/**
 * 总结段落末尾的「看原文」入口（由 `remarkTraceLink` 生成的 `<button data-trace-link>` 渲染而来）。
 * 点击由工作台在正文容器上统一代理（`useSummaryTraceback`），这里只负责外观与可读说明。
 * `select-none`：划线选区跨过它时不会把图标算进引文。
 */
export function TraceLinkButton(props: ComponentProps<'button'>) {
  const { t } = useTranslation()
  return (
    <button
      {...props}
      type="button"
      aria-label={t('traceback.viewSource')}
      title={t('traceback.viewSource')}
      className="ml-1 inline-flex size-5 select-none items-center justify-center rounded-md align-[-0.2em] text-muted-foreground/70 outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <ScrollText className="size-3.5" aria-hidden />
    </button>
  )
}
