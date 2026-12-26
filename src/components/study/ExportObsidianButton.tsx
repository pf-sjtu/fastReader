/**
 * 「导出到 Obsidian」按钮：与「MD」「HTML」并列。点击时才动态加载 jszip；导出中禁用；失败走既有 toast。
 * 笔记从 store 现取（同 ExportPackButton），所以调用方只需传 `bookSummary`。
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderArchive, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { logger } from '@/lib/logger'
import { useNotesStore } from '@/notes/notesStore'
import { buildObsidianInput, exportObsidian, obsidianLabels } from '@/study/exportObsidian'
import type { BookSummary } from '@/types/book'
import { sourceChapterIndexer, useSourceMapStore } from '@/notes/sourceGrouping'
import { triggerBlobDownload } from '@/utils/download'
import { isUsableText } from '@/utils/resultStatus'

export function ExportObsidianButton({ menuHint, bookSummary, fileName }: { menuHint?: string; bookSummary: BookSummary; fileName?: string }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const notes = useNotesStore((s) => s.notes)
  const sources = useSourceMapStore((s) => s.sources)
  const mappings = useSourceMapStore((s) => s.mappings)
  const hasSummary = bookSummary.chapters.some((c) => c.processed && isUsableText(c.summary))

  const run = async () => {
    if (busy) return
    setBusy(true)
    try {
      const input = buildObsidianInput(bookSummary, notes, obsidianLabels(t), {
        fileName,
        sourceChapterIndex: sourceChapterIndexer(sources, mappings, bookSummary.chapters),
      })
      const result = await exportObsidian(input)
      triggerBlobDownload(new Blob([result.bytes as BlobPart], { type: 'application/zip' }), result.filename)
      toast.success(t('study.obsidian.done', { filename: result.filename, count: result.files.length }))
    } catch (error) {
      logger.error('Obsidian 导出失败:', error)
      toast.error(t('study.obsidian.failed'))
    } finally {
      setBusy(false)
    }
  }

  if (menuHint) return (
    <DropdownMenuItem disabled={busy || !hasSummary} onSelect={() => void run()}>
      <FolderArchive className="size-4" />
      <span>{t('study.obsidian.button')}<span className="t-caption block text-muted-foreground">{menuHint}</span></span>
    </DropdownMenuItem>
  )

  return (
    <Button
      variant="ghost"
      size="xs"
      onClick={run}
      disabled={busy || !hasSummary}
      className="min-h-8 gap-1.5 text-xs"
      title={busy ? t('study.obsidian.building') : t('study.obsidian.title')}
      aria-label={t('study.obsidian.button')}
    >
      {busy ? <Loader2 className="size-3.5 animate-spin" /> : <FolderArchive className="size-3.5" />}
      {t('study.obsidian.button')}
    </Button>
  )
}
