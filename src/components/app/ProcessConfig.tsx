import { FileUploadCard } from '@/components/sections/FileUploadCard'
import { ChapterSelectionSection } from '@/components/sections/ChapterSelectionSection'
import { webdavService } from '@/services/webdavService'
import { useCallback } from 'react'
import { hasLocalSummaryEntries } from '@/services/pipeline/persistence'
import { probeFrozenContext } from '@/hooks/useBookContextEstimate'
import type { ConfigStepProps } from './ConfigStep'

type ProcessConfigProps = Pick<ConfigStepProps, 'book' | 'webdavEnabled' | 'onLoadFromCloudCache' | 'onStartProcessing' | 'onSetSelection' | 'preview'>

export function ProcessConfig({ book, webdavEnabled, onLoadFromCloudCache, onStartProcessing, onSetSelection, preview }: ProcessConfigProps) {
  const { file, extractedChapters, bookData, getBookId, customPrompt } = book
  // 稳定引用：预估里的冻结快照查询只在书 / 补充提示词变化时重跑
  const probeFrozen = useCallback(() => getBookId().then((id) => probeFrozenContext(id, customPrompt)), [getBookId, customPrompt])
  return (
    <div className="flex flex-col md:flex-row gap-3 md:gap-4 min-w-0">
      <div className="flex-1 space-y-4 min-w-0">
        <FileUploadCard
          file={file}
          processing={book.processing}
          extractingChapters={book.extractingChapters}
          pdfImport={book.pdfImport}
          onCancelPdfImport={book.cancelPdfImport}
          onApplyOcr={book.extractWithOcr}
          isCheckingCloudCache={book.isCheckingCloudCache}
          cloudCacheMetadata={book.cloudCacheMetadata}
          cloudCacheContent={book.cloudCacheContent}
          cloudChartsFileFound={book.cloudChartsFileFound}
          cloudCacheIsPartial={book.cloudCacheIsPartial}
          cloudCacheStatusUnknown={book.cloudCacheStatusUnknown}
          webdavEnabled={webdavEnabled}
          webdavInitialized={webdavService.isInitialized()}
          onFileSelect={book.handleFileSelect}
          onExtractChapters={book.extractChapters}
          onClearCache={book.clearBookCache}
          onOpenWebDAVBrowser={book.openWebDAVBrowser}
          onLoadFromCloudCache={onLoadFromCloudCache}
        />

        {extractedChapters && bookData && (
          <ChapterSelectionSection
            extractedChapters={extractedChapters}
            bookData={bookData}
            selectedChapters={book.selectedChapters}
            customPrompt={book.customPrompt}
            processing={book.processing}
            extractingChapters={book.extractingChapters}
            preflight={book.preflight}
            onChapterSelect={book.handleChapterSelect}
            onSelectAll={book.handleSelectAll}
            onSetSelection={onSetSelection}
            onCustomPromptChange={book.setCustomPrompt}
            onViewChapterContent={book.handleViewChapterContent}
            onStartProcessing={onStartProcessing}
            hasExistingResult={!!book.cloudCacheMetadata}
            checkLocalResult={() => book.getBookId().then((id) => hasLocalSummaryEntries(id))}
            probeFrozen={probeFrozen}
          />
        )}
      </div>

      {preview}
    </div>
  )
}
