import React, { useState } from 'react'
import { Upload, Cloud, Check } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { DropdownMenuItem } from './ui/dropdown-menu'
import { Button } from './ui/button'
import { useWebDAVConfig, useAIConfig, useProcessingOptions } from '../stores/configStore'

import { cloudCacheService } from '../services/cloudCacheService'
import { startSummary, fixedIO } from '../services/cloudWrite/io'
import { prepareSummary } from '../services/cloudWrite/commit'
import { sourceDigest } from '@/services/source/identity'
import { summaryReport } from '@/services/failure/sync'
import { showSyncFailure } from '@/services/failure/syncNotice'
import { PendingStorageError } from '@/services/cloudWrite/pending'
import { saveWhole } from '../services/cloudWrite/upload'
import { metadataFormatter } from '../services/metadataFormatter'
import { chaptersComplete, missingBookStep } from '@/utils/chapterResults'
import { getActiveExtractionVersion } from '../services/extraction/version'
import { toast } from 'sonner'
import type { BookSummary } from '../hooks/useBookProcessing'


interface UploadToWebDAVButtonProps {
  bookSummary: BookSummary
  file: File | null
  menuHint?: string
  className?: string
  chapterNamingMode?: 'auto' | 'numbered'
}

export const UploadToWebDAVButton: React.FC<UploadToWebDAVButtonProps> = ({
  bookSummary,
  file,
  menuHint,
  className = "",
  chapterNamingMode = 'auto'
}) => {
  const { t } = useTranslation()
  const webdavConfig = useWebDAVConfig()
  const aiConfig = useAIConfig()
  const processingOptions = useProcessingOptions()
  const [isUploading, setIsUploading] = useState(false)

  const [uploadStatus, setUploadStatus] = useState<'idle' | 'exists' | 'uploaded' | 'error'>('idle')


  // 生成处理元数据
  const generateMetadata = (source: string) => {
    if (!bookSummary || !file) return null

    // 计算原始内容字符数
    const originalCharCount = bookSummary.chapters.reduce(
      (total: number, chapter: BookSummary['chapters'][number]) => total + (chapter.content?.length || 0),
      0
    )

    // 计算处理后内容字符数
    const processedCharCount = bookSummary.chapters.reduce(
      (total: number, chapter: BookSummary['chapters'][number]) => total + (chapter.summary?.length || 0),
      0
    )

    // 选中的章节：有 summary 就算选中
    const selectedChapters = bookSummary.chapters
      .map((_: unknown, index: number) => index + 1)
      .filter((_: unknown, index: number) => bookSummary.chapters[index]?.summary)

    return metadataFormatter.generate({
      source,
      fileName: file.name,
      bookTitle: bookSummary.title,
      model: bookSummary.model || aiConfig.model,
      chapterDetectionMode: processingOptions.chapterDetectionMode,
      epubTocDepth: processingOptions.epubTocDepth,
      selectedChapters: selectedChapters,
      chapterCount: bookSummary.chapters.length,
      ...(bookSummary.stopReason || !chaptersComplete(bookSummary.chapters) || missingBookStep(bookSummary)
        ? { isPartial: true } : {}),
      originalCharCount: originalCharCount,
      processedCharCount: processedCharCount,
      // 手动上传也要带上提取版本，否则下次续跑会按版本 1 重提取
      extractionVersion: getActiveExtractionVersion() ?? undefined
    })
  }

  // 生成markdown内容 - 使用统一格式
  const generateMarkdownContent = (source: string) => {
    if (!bookSummary || !file) return ''

    const chapters = bookSummary.chapters.map((chapter) => ({
      id: chapter.id,
      title: chapter.title,
      summary: chapter.summary || ''
    }))

    const bookData = {
      title: bookSummary.title,
      author: bookSummary.author,
      chapters: chapters,
      overallSummary: bookSummary.overallSummary,
      connections: bookSummary.connections,
      charts: bookSummary.charts
        ? (bookSummary.charts as unknown as Record<string, unknown>)
        : null,
    }

    const metadata = generateMetadata(source)
    return metadataFormatter.formatUnified(bookData, metadata || undefined, chapterNamingMode)
  }

  // 云端文件名与云缓存读取共用同一规则（{sanitizedName}-完整摘要.md）
  const generateFileName = () => (file ? cloudCacheService.getCacheFileName(file.name) : '')

  // 上传文件到WebDAV
  const uploadToWebDAV = async () => {
    if (!webdavConfig.enabled) {
      toast.error(t('webdav.notEnabled'))
      return
    }

    if (!bookSummary || !file) {
      toast.error(t('webdav.noContent'))
      return
    }

    setIsUploading(true)
    setUploadStatus('idle')

    const report = summaryReport()
    try {
      const start = await startSummary(file.name)
      const fileName = generateFileName()
      const p = await prepareSummary(generateMarkdownContent(await sourceDigest(file)), bookSummary)
      let verifyUpload = () => start.io.read(start.path)
      const r = await saveWhole(start, file.name, p, {
        manual: true, report, destination: (io, path) => { verifyUpload = () => io.read(path) }
      })
      report.outcome = r
      if (r === 'conflict' || r === 'changed') return
      if (r !== 'saved') {
        setUploadStatus('error')
        showSyncFailure(report)
        return
      }
      const verify = await verifyUpload()
      if (verify.status === 'missing') throw new Error(t('upload.verifyMissing'))
      if (verify.status !== 'ok') toast.warning(t('upload.verifyUnknown'))
      const chartsNote = bookSummary.charts ? t('upload.chartsIncluded') : ''
      setUploadStatus('uploaded')
      toast.success(t('upload.success', { fileName, note: chartsNote }))
    } catch (error) {
      setUploadStatus('error')
      if (error instanceof PendingStorageError) {
        report.storageError = error.message
        showSyncFailure(report)
        return
      }
      toast.error(t('upload.failedWithError', { error: error instanceof Error ? error.message : t('common.unknownError') }))
    } finally {
      setIsUploading(false)
    }
  }

  // 书目或同步目录变化时检查云端是否已有同名文件（三态：unknown 不能当成不存在）。
  // 依赖派生出的远程路径而不是 bookSummary 对象：处理中摘要对象频繁变化，不应反复探测
  const remotePath = webdavConfig.enabled && bookSummary && file ? `${webdavConfig.syncPath}/${generateFileName()}` : null
  React.useEffect(() => {
    if (!remotePath) return
    let cancelled = false
    fixedIO().read(remotePath).then(r => r.status === 'ok' ? 'exists' : r.status === 'missing' ? 'missing' : 'unknown')
      .then((status) => {
        if (cancelled) return
        setUploadStatus(status === 'exists' ? 'exists' : 'idle')
      })
      .catch((error) => {
        console.error('检查文件存在失败:', error)
        if (!cancelled) setUploadStatus('error')
      })
    return () => {
      cancelled = true
    }
  }, [remotePath])

  // WebDAV 未启用，或没有本地源文件（书是从云缓存/历史/书库打开的：云端文件名与元数据都以源文件为准，
  // 且内容本就来自云端）时不显示按钮，免得点了只得到一句「暂无内容可上传」
  if (!webdavConfig.enabled || !file) {
    // 工作台导出菜单保留入口并解释不可用原因，经典布局仍隐藏独立按钮。
    return menuHint ? (
      <DropdownMenuItem disabled>
        <Upload className="size-4" />
        <span>{t('upload.uploadToWebDAV')}
          <span className="t-caption block text-muted-foreground">{t(webdavConfig.enabled ? 'upload.noFileSelected' : 'webdav.notEnabled')}</span>
        </span>
      </DropdownMenuItem>
    ) : null
  }

  if (menuHint) {
    const label = isUploading ? t('upload.uploading') : uploadStatus === 'exists' ? t('upload.exists')
      : uploadStatus === 'uploaded' ? t('upload.reupload') : t('upload.uploadToWebDAV')
    return (
      <DropdownMenuItem disabled={isUploading} onSelect={() => void uploadToWebDAV()}>
        <Upload className="size-4" />
        <span>{label}<span className="t-caption block text-muted-foreground">{menuHint}</span></span>
      </DropdownMenuItem>
    )
  }

  // 根据状态显示不同的按钮
  const renderButton = () => {
    if (isUploading) {
      return (
        <Button variant="outline" size="sm" disabled className={className}>
          <Upload className="h-4 w-4 mr-1 animate-spin" />
          {t('upload.uploading')}
        </Button>
      )
    }

    if (uploadStatus === 'uploaded') {
      return (
        <Button
          variant="outline"
          size="sm"
          onClick={() => uploadToWebDAV()}
          // hover 用状态色本身（比 --*-border 档更深）：同值等于没有 hover 反馈
          className={`${className} border-success-border hover:border-success hover:bg-success-muted`}
          title={t('upload.reupload')}
        >
          <Check className="h-4 w-4 mr-1 text-success" />
          {t('upload.uploaded')}
        </Button>
      )
    }

    if (uploadStatus === 'exists') {
      return (
        <Button
          variant="outline"
          size="sm"
          onClick={() => uploadToWebDAV()}
          className={`${className} border hover:border-foreground/20 hover:bg-accent`}
          title={t('upload.clickToOverwrite')}
        >
          <Cloud className="h-4 w-4 mr-1 text-primary" />
          {t('upload.exists')}
        </Button>
      )
    }

    return (
      <Button
        variant="outline"
        size="sm"
        onClick={() => uploadToWebDAV()}
        className={className}
        title={t('upload.uploadToWebDAV')}
      >
        <Upload className="h-4 w-4 mr-1" />
        {t('upload.upload')}
      </Button>
    )
  }

  return renderButton()
}
