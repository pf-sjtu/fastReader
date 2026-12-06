import { useTranslation } from 'react-i18next'
import { Download, MoreHorizontal } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { FontSizeControl } from '@/components/FontSizeControl'
import { ExportPackButton } from '@/components/study/ExportPackButton'
import { ExportObsidianButton } from '@/components/study/ExportObsidianButton'
import { UploadToWebDAVButton } from '@/components/UploadToWebDAVButton'
import type { BookSummary, ProcessingMode } from '@/types/book'

/** 操作区：字号 / MD / 学习包 / 上传云端 */
export function ResultActions({
  processingMode, bookSummary, file, onDownloadAllMarkdown, className = '', workspaceStatus,
}: {
  processingMode: ProcessingMode
  bookSummary: BookSummary | null
  file: File | null
  onDownloadAllMarkdown: () => void
  className?: string
  workspaceStatus?: ReactNode
}) {
  const { t } = useTranslation()
  if (workspaceStatus !== undefined) return (
    <div className={`flex shrink-0 items-center gap-1 ${className}`} data-slot="result-actions">
      {/* 初始化已保存的字号；菜单内容只在打开时挂载。 */}
      <div className="hidden" aria-hidden="true"><FontSizeControl variant="compact" showLabel={false} /></div>
      {processingMode === 'summary' && bookSummary && <>
        <Button variant="ghost" size="xs" onClick={onDownloadAllMarkdown} title={t('download.downloadAllMarkdown')} aria-label={t('download.downloadAllMarkdown')} className="hidden @[390px]:inline-flex">
          <Download className="size-4" /><span className="hidden @[540px]:inline">MD</span>
        </Button>
        <div className="hidden @[430px]:block"><ExportPackButton bookSummary={bookSummary} compact /></div>
      </>}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={t('workspace.dock.more')} title={t('workspace.dock.more')}><MoreHorizontal className="size-4" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="space-y-2 p-3">
          <FontSizeControl variant="compact" />
          {processingMode === 'summary' && bookSummary && <div className="flex flex-wrap items-center gap-1">
            <Button variant="ghost" size="xs" onClick={onDownloadAllMarkdown}><Download className="size-4" /> MD</Button>
            <ExportPackButton bookSummary={bookSummary} />
            <ExportObsidianButton bookSummary={bookSummary} fileName={file?.name} />
            <UploadToWebDAVButton bookSummary={bookSummary} file={file} chapterNamingMode="numbered" />
          </div>}
          {workspaceStatus}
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
