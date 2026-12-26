import { useTranslation } from 'react-i18next'
import { Download, MoreHorizontal, Search, Type } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { FontSizeControl } from '@/components/FontSizeControl'
import { ExportPackButton } from '@/components/study/ExportPackButton'
import { ExportObsidianButton } from '@/components/study/ExportObsidianButton'
import { UploadToWebDAVButton } from '@/components/UploadToWebDAVButton'
import type { BookSummary, ProcessingMode } from '@/types/book'

/** 操作区：字号 / MD / 学习包 / 上传云端 */
export function ResultActions({
  processingMode, bookSummary, file, onDownloadAllMarkdown, className = '', commands,
}: {
  processingMode: ProcessingMode
  bookSummary: BookSummary | null
  file: File | null
  onDownloadAllMarkdown: () => void
  className?: string
  commands?: { openSearch: () => void; openPalette: () => void; openHelp: () => void }
}) {
  const { t } = useTranslation()
  if (commands) return (
    <div className={`flex shrink-0 items-center gap-1 ${className}`} data-slot="result-actions">
      <Button variant="ghost" size="icon-sm" onClick={() => commands.openSearch()}
        aria-label={t('search.title')} title={`${t('search.title')} (/)`}>
        <Search className="size-4" />
      </Button>
      {processingMode === 'summary' && bookSummary && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="xs" title={t('workspace.export')} aria-label={t('workspace.export')}>
              <Download className="size-4" /><span className="hidden @[420px]:inline">{t('workspace.export')}</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" aria-label={t('workspace.export')}>
            <DropdownMenuItem onSelect={onDownloadAllMarkdown}>
              <Download className="size-4" />
              <span>Markdown<span className="t-caption block text-muted-foreground">{t('workspace.mdHint')}</span></span>
            </DropdownMenuItem>
            <ExportPackButton bookSummary={bookSummary} menuHint={t('workspace.packHint')} />
            <ExportObsidianButton bookSummary={bookSummary} fileName={file?.name} menuHint={t('workspace.obsidianHint')} />
            <UploadToWebDAVButton bookSummary={bookSummary} file={file} chapterNamingMode="numbered" menuHint={t('workspace.uploadHint')} />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <div className="hidden @[660px]:block"><FontSizeControl variant="compact" showLabel={false} /></div>
      <Dialog>
        <DialogTrigger asChild>
          <Button variant="ghost" size="icon-sm" className="@[660px]:hidden" title={t('fontSize.title')} aria-label={t('fontSize.title')}>
            <Type className="size-4" />
          </Button>
        </DialogTrigger>
        <DialogContent className="max-w-xs" aria-describedby={undefined}>
          <DialogHeader><DialogTitle>{t('fontSize.title')}</DialogTitle></DialogHeader>
          <FontSizeControl showLabel={false} />
        </DialogContent>
      </Dialog>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={t('workspace.dock.more')} title={t('workspace.dock.more')}>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={commands.openPalette}>{t('palette.title')}</DropdownMenuItem>
          <DropdownMenuItem onSelect={commands.openHelp}>{t('palette.actions.help')}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className}`} data-slot="result-actions">
      <FontSizeControl variant="compact" showLabel={false} />
      {processingMode === 'summary' && bookSummary && (
        <>
          <Button
            variant="outline"
            size="sm"
            onClick={onDownloadAllMarkdown}
            className="flex min-h-8 items-center gap-1.5 text-xs"
            title={t('download.downloadAllMarkdown')}
          >
            <Download className="h-3.5 w-3.5" />
            MD
          </Button>
          <ExportPackButton bookSummary={bookSummary} />
          <ExportObsidianButton bookSummary={bookSummary} fileName={file?.name} />
          <UploadToWebDAVButton bookSummary={bookSummary} file={file} chapterNamingMode="numbered" />
        </>
      )}
    </div>
  )
}
