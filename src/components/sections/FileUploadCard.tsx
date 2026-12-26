import { useRef, useCallback, useState, lazy, Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Upload, Loader2, List, Trash2 } from 'lucide-react'
import { ConfigDialog } from '@/components/project/ConfigDialog'
import { BatchProcessingDialog } from '@/components/project/BatchProcessingDialog'
import { CloudCacheSection } from './CloudCacheSection'
import { FileDropZone } from './FileDropZone'
import { ProcessingModePicker } from './ProcessingModePicker'
import type { ProcessingMetadata } from '@/services/cloudCacheService'
import { useConfigStore } from '@/stores/configStore'
import { openSettings } from '@/stores/openSettings'
import type { PdfImportState } from '@/hooks/useBookFile'
import { PdfImportStatus } from './PdfImportStatus'
import { isScannedPdf } from '@/services/ocr/scanned'
import type { OpenFileOptions } from '@/services/runRecovery/execution'

// 文档导入（网页 / HTML / DOCX）：对话框与转换模块都按需加载，不进首屏
const ImportDialog = lazy(() => import('@/components/import/ImportDialog').then((m) => ({ default: m.ImportDialog })))
// 扫描版 PDF 识别：只在整本无文本时才加载
const OcrPanel = lazy(() => import('./OcrPanel').then((m) => ({ default: m.OcrPanel })))

interface FileUploadCardProps {
  file: File | null
  selectionReady?: boolean
  processing: boolean
  extractingChapters: boolean
  pdfImport?: PdfImportState | null
  onCancelPdfImport?: () => void
  /** 扫描版 PDF：带上识别文本重新提取 */
  onApplyOcr?: (pages: ReadonlyMap<number, string>) => void
  isCheckingCloudCache: boolean
  cloudCacheMetadata: ProcessingMetadata | null
  cloudCacheContent: string | null
  cloudChartsFileFound?: boolean
  /** 云缓存存在但不完整（含失败章节） */
  cloudCacheIsPartial?: boolean
  /** 无法确认云端缓存状态（网络/鉴权异常），不等于无缓存 */
  cloudCacheStatusUnknown?: boolean
  webdavEnabled: boolean
  webdavInitialized: boolean
  onFileSelect: (file: File, options?: OpenFileOptions) => void
  onExtractChapters: () => void
  onClearCache: () => void
  onOpenWebDAVBrowser: () => void
  onLoadFromCloudCache: () => void | Promise<void>
}

export function FileUploadCard({
  file,
  selectionReady = false,
  processing,
  extractingChapters,
  pdfImport,
  onCancelPdfImport,
  onApplyOcr,
  isCheckingCloudCache,
  cloudCacheMetadata,
  cloudCacheContent,
  cloudChartsFileFound = false,
  cloudCacheIsPartial = false,
  cloudCacheStatusUnknown = false,
  webdavEnabled,
  webdavInitialized,
  onFileSelect,
  onExtractChapters,
  onClearCache,
  onOpenWebDAVBrowser,
  onLoadFromCloudCache
}: FileUploadCardProps) {
  const { t, i18n } = useTranslation()
  const chinese = i18n?.language?.startsWith('zh')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [expandedFile, setExpandedFile] = useState<File | null>(null)
  const compact = !!file && selectionReady && expandedFile !== file
  const [showDavHint, setShowDavHint] = useState(false)
  const davReady = webdavEnabled && webdavInitialized
  const processingMode = useConfigStore((s) => s.processingOptions.processingMode)
  const setProcessingMode = useConfigStore((s) => s.setProcessingMode)

  const handleFileChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = event.target.files?.[0]
    if (!selectedFile) return
    onFileSelect(selectedFile)
  }, [onFileSelect])

  const triggerFileInput = () => {
    fileInputRef.current?.click()
  }

  return (
    <Card>
      <span role="status" className={compact && extractingChapters ? 't-caption px-2.5 sm:px-4' : 'sr-only'}>
        {extractingChapters && !pdfImport && t('progress.extractingChapters')}
      </span>
      {file && selectionReady && (
        <div className="flex min-w-0 items-center gap-2 px-2.5 sm:px-4">
          <span className="min-w-0 flex-1 truncate text-sm font-medium" title={file.name}>{file.name}</span>
          <span className="t-caption truncate">{t(processingMode === 'summary' ? 'config.summaryMode'
            : processingMode === 'mindmap' ? 'config.mindmapMode' : 'config.combinedMindmapMode')}</span>
          {compact && <ConfigDialog processing={processing} file={file} />}
          <Button type="button" variant="ghost" size="sm" aria-expanded={!compact}
            onClick={() => setExpandedFile(compact ? file : null)}>
            {compact ? (chinese ? '更换' : 'Change') : (chinese ? '收起' : 'Collapse')}
          </Button>
        </div>
      )}
      {!compact && <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Upload className="h-5 w-5" />
          {t('upload.title')}
        </CardTitle>
        <CardDescription>{t('upload.description')}</CardDescription>
      </CardHeader>}
      <CardContent className="space-y-4 empty:hidden">
        {!compact && <>
        {/* 处理模式：主路径可见，不必进配置 Dialog；三张选择卡一眼看全、一句话看懂差别 */}
        <div className="space-y-2">
          <Label>{t('config.processingMode')}</Label>
          <ProcessingModePicker value={processingMode} onChange={setProcessingMode} disabled={processing} />
        </div>

        <div className="space-y-2">
          <Label htmlFor="file">{t('upload.selectFile')}</Label>
          <FileDropZone
            file={file}
            disabled={processing}
            onPickLocal={triggerFileInput}
            onOpenWebDAV={davReady ? onOpenWebDAVBrowser : () => setShowDavHint(true)}
            onDropFile={onFileSelect}
          >
            <BatchProcessingDialog />
          </FileDropZone>
          {showDavHint && !davReady && (
            <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              {t(webdavEnabled ? 'webdav.notInitialized' : 'webdav.enableFirst')}
              <Button type="button" variant="outline" size="sm" onClick={event => openSettings('webdav', event.currentTarget)}>
                {t('config.tabs.webdav')}
              </Button>
            </div>
          )}
          <Input
            ref={fileInputRef}
            id="file"
            type="file"
            accept=".epub,.pdf,.txt,.md,.markdown"
            onChange={handleFileChange}
            disabled={processing}
            className="hidden"
          />
        </div>

        {/* 操作行：处理这本书的动作（获取章节 / 配置）在左，破坏性的「清除缓存」单独在最右，不与前两者并排抢同一层级 */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              // 必须包一层无参箭头：直接把处理函数挂在 onClick 上，React 会把点击事件当作
              // overrideFile 传进 extractChapters，被格式探测当成「不支持的文件」而报错
              onClick={() => onExtractChapters()}
              disabled={!file || extractingChapters || processing}
              variant="outline"
              size="sm"
              className="flex items-center gap-2 min-h-9"
            >
              {extractingChapters ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t('upload.extractingChapters')}
                </>
              ) : (
                <>
                  <List className="h-4 w-4" />
                  {pdfImport && (pdfImport.status === 'failed' || pdfImport.status === 'cancelled')
                    ? (chinese ? '重新读取 PDF' : 'Read PDF again')
                    : t('upload.extractChapters')}
                </>
              )}
            </Button>
            {pdfImport?.status === 'reading' && (
              <Button type="button" variant="ghost" size="sm" onClick={onCancelPdfImport}>
                {chinese ? '停止读取' : 'Stop reading'}
              </Button>
            )}
            <ConfigDialog processing={processing} file={file} />
            <Button type="button" variant="outline" size="sm" className="min-h-9" disabled={processing} onClick={() => setImportOpen(true)} data-testid="open-import-dialog">
              {t('docImport.entry')}
            </Button>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={onClearCache}
            disabled={processing}
            // 破坏性操作平时不抢眼，悬停才显色；颜色走语义 token，明暗主题都对
            className="flex items-center gap-1 min-h-9 text-muted-foreground hover:text-destructive hover:bg-destructive-muted"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t('upload.clearCache')}
          </Button>
        </div>

        </>}
        {importOpen && (
          <Suspense fallback={null}>
            <ImportDialog open={importOpen} onOpenChange={setImportOpen} onOpen={onFileSelect} />
          </Suspense>
        )}

        {pdfImport && <PdfImportStatus state={pdfImport} chinese={chinese} ocrEntry={!!onApplyOcr} />}
        {onApplyOcr && isScannedPdf(pdfImport) && (
          <Suspense fallback={null}>
            <OcrPanel file={file} active onApply={onApplyOcr} />
          </Suspense>
        )}

        {/* 云端缓存提示 */}
        <CloudCacheSection
          isCheckingCloudCache={isCheckingCloudCache}
          cloudCacheMetadata={cloudCacheMetadata}
          cloudCacheContent={cloudCacheContent}
          cloudChartsFileFound={cloudChartsFileFound}
          cloudCacheIsPartial={cloudCacheIsPartial}
          cloudCacheStatusUnknown={cloudCacheStatusUnknown}
          file={file}
          webdavEnabled={webdavEnabled}
          webdavInitialized={webdavInitialized}
          onLoadFromCloudCache={onLoadFromCloudCache}
        />
      </CardContent>
    </Card>
  )
}
