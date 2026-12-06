/**
 * 「开始处理」前的提取版本确认：章节是按旧规则提取的（书有处理记录）时先问一次，
 * 默认沿用（不重新计费）；选择新规则则按当前版本重新提取，章节可能变化，由用户确认后再开始。
 * 同一本书问过一次就不再问。
 */
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { CURRENT_EXTRACTION_VERSION, type ExtractionVersion } from '@/services/extraction/version'

export interface ExtractionChoiceDeps {
  file: File | null
  extractionVersion: ExtractionVersion | null
  /** 真正开始处理 */
  proceed: () => Promise<void> | void
  /** 按当前版本重新提取章节 */
  reextract: () => Promise<void> | void
}

/** 纯判断：已按旧版本提取且这本书还没问过 */
export function needsExtractionChoice(version: ExtractionVersion | null, asked: boolean): boolean {
  return version !== null && version < CURRENT_EXTRACTION_VERSION && !asked
}

export function useExtractionChoice({ file, extractionVersion, proceed, reextract }: ExtractionChoiceDeps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [askedFor, setAskedFor] = useState<File | null>(null)
  const asked = !!file && askedFor === file

  /** 代替直接开始处理：需要确认时先弹框 */
  const start = useCallback(async () => {
    if (needsExtractionChoice(extractionVersion, asked)) {
      setOpen(true)
      return
    }
    await proceed()
  }, [extractionVersion, asked, proceed])

  const keep = useCallback(async () => {
    setAskedFor(file)
    setOpen(false)
    await proceed()
  }, [file, proceed])

  const upgrade = useCallback(async () => {
    setAskedFor(file)
    setOpen(false)
    await reextract()
    toast.info(t('extractionVersion.reextracted'))
  }, [file, reextract, t])

  return { start, dialog: { open, onOpenChange: setOpen, onKeep: keep, onUpgrade: upgrade } }
}
