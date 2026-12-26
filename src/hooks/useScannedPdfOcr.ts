/**
 * 扫描版 PDF 识别的界面状态机（add-scanned-pdf-ocr）。
 *
 * idle → checking（打开 PDF、算指纹、合并本机 / 云端已有结果）→
 *   - 当前模型已覆盖全书：直接把识别文本交回提取（零费用，「不重新付费」）
 *   - 否则 ready（入口）→ confirm（页范围 + 预估，必须逐次确认）→ running ⇄ paused（校准超支）→
 *     finished（有失败页：只重试失败页 / 忽略继续）或 applied / unsupported
 * 试探与失败都不写共享的模型经验存档（recognizePageImage 不走那条路径）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useConfigStore } from '@/stores/configStore'
import { AIService } from '@/services/ai/aiService'
import { createUsageHandler } from '@/services/usage/recorder'
import type { OcrSession } from '@/services/ocr/ocrSession'
import { openOcrSession } from '@/services/ocr/openForFile'
import { OCR_PROMPT } from '@/services/ocr/prompt'
import { calibrate, estimateOcr, pagesInRange, type OcrEstimate } from '@/services/ocr/estimate'
import type { OcrKey } from '@/services/ocr/ocrBook'
import type { OcrProgress, OcrRunResult } from '@/services/ocr/runOcr'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { UsageReport } from '@/types/ai'

export type OcrPhase =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'error'; message: string }
  | { kind: 'ready' }
  | { kind: 'confirm'; pages: number[]; estimate: OcrEstimate; trial: boolean }
  | { kind: 'running'; progress: OcrProgress; tokens: number }
  | { kind: 'paused'; projected: OcrEstimate; confirmed: OcrEstimate }
  | { kind: 'finished'; failed: OcrRunResult['failed'] }
  | { kind: 'unsupported' }
  | { kind: 'applied'; pages: number }

/**
 * 已自动套用过识别结果的文件：面板在重新提取时会卸载再挂载，状态得放在模块级。
 * 套用后仍提不出章节（如全是空白页）会再次走到入口，不能循环套用。
 */
const autoApplied = new WeakSet<File>()

export function useScannedPdfOcr(file: File | null, active: boolean, onApply: (pages: ReadonlyMap<number, string>) => void) {
  const aiConfig = useConfigStore((s) => s.aiConfig)
  const [phase, setPhase] = useState<OcrPhase>({ kind: 'idle' })
  const [totalPages, setTotalPages] = useState(0)
  const [alternatives, setAlternatives] = useState<OcrKey[]>([])
  const session = useRef<OcrSession | null>(null)
  const pdfRef = useRef<PDFDocumentProxy | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const resumeRef = useRef<((go: boolean) => void) | null>(null)
  const metaRef = useRef<{ title: string; author: string }>({ title: '', author: '' })
  // 试探成功只对当前识别会话有效。目录显式标注的能力优先，不靠已有页缓存推断。
  const [trialSucceeded, setTrialSucceeded] = useState(false)
  const vision = aiConfig.supportsVision ?? (trialSucceeded ? true : undefined)
  const { providerId, provider, apiUrl } = aiConfig
  const model = aiConfig.model

  // onApply 走 ref：它的身份随提取选项变化，不能因此重开会话（重开会重新打开 PDF、重读云端）
  const onApplyRef = useRef(onApply)
  useEffect(() => {
    onApplyRef.current = onApply
  }, [onApply])

  const apply = useCallback(
    (key?: OcrKey) => {
      const s = session.current
      if (!s) return
      if (file) autoApplied.add(file)
      const texts = s.covered(key)
      setPhase({ kind: 'applied', pages: texts.size })
      onApplyRef.current(texts)
    },
    [file]
  )

  // 识别到「整本没有文本」时打开会话；当前模型已覆盖全书就直接用
  useEffect(() => {
    if (!active || !file || !model) return
    let cancelled = false
    setTrialSucceeded(false)
    setPhase({ kind: 'checking' })
    void (async () => {
      try {
        const { session: s, pdf, meta } = await openOcrSession(file, model)
        if (cancelled) return void pdf.destroy()
        pdfRef.current = pdf
        metaRef.current = meta
        session.current = s
        setTotalPages(pdf.numPages)
        setAlternatives(s.alternatives())
        // 同一文件只自动套用一次：套用后仍提不出章节（如全是空白页）会再次走到这里，不能循环
        if (s.covered().size === pdf.numPages && !autoApplied.has(file)) {
          apply()
        } else setPhase({ kind: 'ready' })
      } catch (e) {
        if (!cancelled) setPhase({ kind: 'error', message: e instanceof Error ? e.message : String(e) })
      }
    })()
    return () => {
      cancelled = true
      // 卸载 / 换书 / 换模型按「取消」处理：放开超支暂停的等待，让会话走到落盘与写回云端
      abortRef.current?.abort()
      resumeRef.current?.(false)
      resumeRef.current = null
      void pdfRef.current?.destroy()
      pdfRef.current = null
      session.current = null
    }
  }, [active, file, model, providerId, provider, apiUrl, apply])

  /** 打开确认框：页范围内去掉已识别的页再预估 */
  const prepare = useCallback(
    (from: number, to: number, trial = false) => {
      const s = session.current
      if (!s) return
      const done = new Set(s.covered().keys())
      const pages = pagesInRange(from, to, s.init.totalPages, done).slice(0, trial ? 1 : undefined)
      setPhase({ kind: 'confirm', pages, estimate: estimateOcr(pages.length, model), trial })
    },
    [model]
  )

  const prepareFailed = useCallback(
    (failed: number[]) => setPhase({ kind: 'confirm', pages: failed, estimate: estimateOcr(failed.length, model), trial: vision === undefined }),
    [model, vision]
  )

  const start = useCallback(
    async (pages: number[], confirmed: OcrEstimate, trial: boolean) => {
      const s = session.current
      if (!s) return
      const { aiConfig: cfg, aiServiceOptions, processingOptions } = useConfigStore.getState()
      if (cfg.model !== model || cfg.providerId !== providerId || cfg.provider !== provider || cfg.apiUrl !== apiUrl) return
      const usage = { inputTokens: 0, outputTokens: 0 }
      const record = createUsageHandler(() => metaRef.current)
      const ai = new AIService({ ...cfg }, undefined, {
        ...aiServiceOptions,
        onUsage: (u: UsageReport) => {
          record(u)
          usage.inputTokens += u.onlyTotal ? u.total : u.input
          usage.outputTokens += u.output
        },
      })
      const ac = new AbortController()
      abortRef.current = ac
      let paused = false
      let lastProgress: OcrProgress = { total: pages.length, done: 0, failed: 0, cached: 0 }
      setPhase({ kind: 'running', progress: lastProgress, tokens: 0 })
      const result = await s.run({
        recognize: (image, signal) => ai.recognizePageImage(OCR_PROMPT, image, { signal }),
        pages,
        concurrency: Math.max(1, processingOptions.chapterConcurrency || 1),
        signal: ac.signal,
        // 暂停期间在途的页仍会完成：别让它们的进度把确认框顶掉
        onProgress: (progress) => {
          if (session.current !== s) return
          lastProgress = progress
          if (!paused) setPhase({ kind: 'running', progress, tokens: usage.inputTokens + usage.outputTokens })
        },
        onCalibrate: async (completed) => {
          if (session.current !== s || ac.signal.aborted) return false
          const { projected, overrun } = calibrate(confirmed, { pages: completed, ...usage }, model)
          if (!overrun) return true
          paused = true
          setPhase({ kind: 'paused', projected, confirmed })
          return new Promise<boolean>((resolve) => {
            resumeRef.current = (go) => {
              paused = false
              if (go) setPhase({ kind: 'running', progress: lastProgress, tokens: usage.inputTokens + usage.outputTokens })
              resolve(go)
            }
          })
        },
      })
      if (session.current !== s) return
      abortRef.current = null
      if (result.stopped === 'unsupported') return setPhase({ kind: 'unsupported' })
      if (result.stopped === 'cancelled' || result.stopped === 'declined') return setPhase({ kind: 'ready' })
      if (result.failed.length) return setPhase({ kind: 'finished', failed: result.failed })
      // 试探成功：回到入口，让用户按全书再确认一次
      if (trial && s.covered().size < s.init.totalPages) {
        if (result.texts.size > lastProgress.cached) setTrialSucceeded(true)
        return setPhase({ kind: 'ready' })
      }
      if (s.covered().size === 0) return setPhase({ kind: 'ready' })
      apply()
    },
    [apply, model, providerId, provider, apiUrl]
  )

  const resume = useCallback((go: boolean) => {
    resumeRef.current?.(go)
    resumeRef.current = null
  }, [])
  const cancel = useCallback(() => {
    abortRef.current?.abort()
    resume(false)
  }, [resume])
  const back = useCallback(() => setPhase({ kind: 'ready' }), [])

  return {
    phase,
    totalPages,
    vision,
    model,
    alternatives,
    coveredCount: session.current?.covered().size ?? 0,
    prepare,
    prepareFailed,
    start,
    resume,
    cancel,
    back,
    apply,
  }
}
