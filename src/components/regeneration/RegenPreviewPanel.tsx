import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkCjkFriendly from 'remark-cjk-friendly'
import { Loader2 } from 'lucide-react'
import { cleanStreamPreview } from '@/services/ai/streamPreview'
import { previewFor, useRegenPreviewStore, type RegenPreviewPhase } from '@/services/regeneration/regenPreview'
import { prepareMarkdownForRender } from '@/lib/markdown'

const REMARK_PLUGINS = [remarkGfm, remarkCjkFriendly]

const LABEL: Record<RegenPreviewPhase, string> = {
  generating: 'streaming.generating',
  rewriting: 'streaming.rewriting',
  retrying: 'streaming.retrying',
  repairing: 'streaming.repairing',
}

/**
 * 单章重生成中的新版本预览：放在章节卡头部的插槽里，旧总结照常显示在下方，
 * 结束后预览移除、最终结果一次性替换旧总结（卡片顶部之上的内容不变，顶部位置不跳）。
 * 预览不渲染富内容块（占位），不渲染原始 HTML。
 */
export function RegenPreviewPanel({ bookKey, chapterId }: { bookKey: string | null; chapterId: string }) {
  const { t } = useTranslation()
  // 只认领当前书的这一章：章 id 在不同书之间会撞
  const preview = useRegenPreviewStore((s) => previewFor(s.preview, bookKey, chapterId))
  const clean = useMemo(() => (preview ? cleanStreamPreview(preview.text, t('streaming.placeholder')) : null), [preview, t])
  if (!preview || !clean) return null
  return (
    <div className="mt-2 rounded-md border border-dashed bg-muted/40 px-3 py-2" data-testid="regen-preview" aria-live="polite">
      <p className="t-caption flex items-center gap-1.5 text-muted-foreground">
        <Loader2 className="size-3 animate-spin" />
        {t(LABEL[preview.phase])} · {t('streaming.regenPreview')}
      </p>
      {clean.text && (
        <div className="prose prose-sm mt-1 max-h-80 max-w-none overflow-y-auto break-words">
          <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>{prepareMarkdownForRender(clean.text)}</ReactMarkdown>
        </div>
      )}
    </div>
  )
}
