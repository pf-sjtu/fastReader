/**
 * 一本扫描书的识别会话：打开时合并本机与云端的已有结果，运行时只为没有结果的页付费，
 * 结束（含取消）后落本机并尽力写回云端信封。依赖全部注入，界面层只负责确认与展示。
 */
import type { ImageInput } from '@/types/ai'
import type { SyncContext } from '@/services/artifacts'
import { addPage, alternativeKeys, coveredPages, findPage, type OcrBook, type OcrKey } from './ocrBook'
import { loadOcrBook, pushOcr, type OcrLocalStore, type OcrPull, type OcrPush } from './ocrSync'
import { runOcr, type OcrProgress, type OcrRunResult } from './runOcr'
import type { PageEncoder } from './renderPage'

export interface OcrSessionDeps {
  local: OcrLocalStore
  ctx: SyncContext | null
  encoder(page: number): PageEncoder
  now(): number
}

export interface OcrSessionInit {
  /** 内容指纹（cacheKeys.bookIdentity，不含修改时间） */
  fp: string
  key: OcrKey
  totalPages: number
  meta: { title: string; author?: string }
}

/** 本机缓存每识别这么多页落一次盘（整本一条记录，逐页写是 O(n²) 的写入量） */
const SAVE_EVERY = 5

export class OcrSession {
  readonly init: OcrSessionInit
  private deps: OcrSessionDeps
  book: OcrBook
  cloud: OcrPull

  private constructor(init: OcrSessionInit, deps: OcrSessionDeps, book: OcrBook, cloud: OcrPull) {
    this.init = init
    this.deps = deps
    this.book = book
    this.cloud = cloud
  }

  static async open(init: OcrSessionInit, deps: OcrSessionDeps): Promise<OcrSession> {
    const { book, cloud } = await loadOcrBook(deps.local, deps.ctx, init.fp)
    return new OcrSession(init, deps, book, cloud)
  }

  get allPages(): number[] {
    return Array.from({ length: this.init.totalPages }, (_, i) => i + 1)
  }

  /** 当前键（模型 + 提示词 + 档位）已识别的页 */
  covered(key: OcrKey = this.init.key): Map<number, string> {
    return coveredPages(this.book, key, this.allPages)
  }

  /** 别的键能完整覆盖全书的（换过模型） */
  alternatives(): OcrKey[] {
    return alternativeKeys(this.book, this.init.key, this.allPages)
  }

  /** 识别；已有结果的页零调用。返回本轮结果与云端写回结果 */
  async run(opts: {
    /** 每轮现建：确认时的模型与用量统计都绑定在这一轮 */
    recognize(image: ImageInput, signal: AbortSignal): Promise<string>
    pages: readonly number[]
    concurrency: number
    signal: AbortSignal
    onProgress?: (p: OcrProgress) => void
    onCalibrate?: (completed: number) => Promise<boolean>
  }): Promise<OcrRunResult & { push: OcrPush | 'skipped' }> {
    const { key, fp } = this.init
    let unsaved = 0
    const flush = async () => {
      unsaved = 0
      await this.deps.local.set(fp, this.book).catch(() => {})
    }
    let result: OcrRunResult
    try {
      result = await runOcr({
        pages: opts.pages,
        concurrency: opts.concurrency,
        signal: opts.signal,
        onProgress: opts.onProgress,
        // 暂停等用户确认前先把已付费的页落盘：用户可能就此离开
        onCalibrate: opts.onCalibrate
          ? async (completed) => {
              await flush()
              return opts.onCalibrate!(completed)
            }
          : undefined,
        deps: {
          cached: (page) => findPage(this.book, page, key)?.text,
          encoder: (page) => this.deps.encoder(page),
          recognize: opts.recognize,
          save: async (page, text) => {
            this.book = addPage(this.book, page, { ...key, text, at: this.deps.now() })
            if (++unsaved >= SAVE_EVERY) await flush()
          },
        },
      })
    } finally {
      // 取消 / 出错也要把已完成的页落盘：这些页已经付过费
      await flush()
    }
    if (!this.deps.ctx) return { ...result, push: 'skipped' }
    const pushed = await pushOcr(this.deps.ctx, fp, this.book, this.init.meta, this.deps.now)
    this.book = pushed.book
    if (pushed.result === 'saved') await flush()
    return { ...result, push: pushed.result }
  }
}
