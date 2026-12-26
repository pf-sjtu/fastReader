/**
 * AI Provider 基类
 * 提供共享的重试逻辑和工具方法
 */

import { DispatchStopped, fatalReason, type RunControl } from '../failure/run'
import { providerWait, reportedUsage } from '../processingFeedback'
import { estimateRequest } from '../runEstimate'
import { failureFrom, httpEvidence } from '../failure/classify'
import { rejectsImageInput } from '../ocr/visionError'
import type {
  AICallOptions,
  AIGenerateResult,
  AIProviderConfig,
  AIProviderType,
  AIServiceOptions,
  CancellableAIProvider,
  GenerateContentRequest,
  RateLimitError
} from './types'
import type { UsageReport } from '../../types/ai'
import { buildUsageReport, type RawUsage } from './usageReport'
import { identifyRateLimitError, proxyFetch } from './utils'
import {
  AIRequestError,
  abortableSleep,
  backoffDelay,
  classifyError,
  DEFAULT_RETRY_BASE_MS,
  getServerRetryAfterMs,
  getProviderCooldownRemaining,
  parseRetryAfterBody,
  parseRetryAfterHeader,
  RETRY_MAX_DELAY_MS,
  RETRY_TRANSIENT_BASE_MAX_MS,
  setProviderCooldown,
  throwIfAborted,
  waitProviderCooldown
} from './retry'
import { logger } from '../../lib/logger'
import {
  getLearnedParams,
  learnedParamsKey,
  rememberParams,
  resolveMaxOutputTokens,
  type LearnedParams
} from './outputBudget'

/** finishReason 表示输出被长度上限截断（OpenAI: length；Gemini: MAX_TOKENS） */
export function isTruncatedFinishReason(reason: string | undefined | null): boolean {
  if (!reason) return false
  const r = reason.toLowerCase()
  return r === 'length' || r === 'max_tokens'
}

export abstract class BaseAIProvider implements CancellableAIProvider {
  protected config: AIProviderConfig
  protected options: { maxRetries: number; baseRetryDelay: number }
  protected onTokenUsage?: (tokens: number) => void
  protected onUsage?: (usage: UsageReport) => void

  abstract readonly type: AIProviderType
  abstract readonly name: string
  abstract readonly supportsSystemPrompt: boolean
  abstract readonly supportsStreaming: boolean

  constructor(config: AIProviderConfig, options?: AIServiceOptions) {
    this.config = config
    this.options = {
      maxRetries: options?.maxRetries ?? 3,
      baseRetryDelay: options?.baseRetryDelay ?? DEFAULT_RETRY_BASE_MS
    }
    this.onTokenUsage = options?.onTokenUsage
    this.onUsage = options?.onUsage
  }

  protected abstract doGenerateContent(
    request: GenerateContentRequest,
    opts?: AICallOptions
  ): Promise<AIGenerateResult>

  async generateContent(request: GenerateContentRequest, opts?: AICallOptions): Promise<AIGenerateResult> {
    let attempt = 0
    const result = await this.executeWithRetry(
      () => {
        // 整请求重试：通知流式预览清空重来（只用于呈现，回调抛错吞掉）
        if (++attempt > 1 && opts?.onRetry) {
          try {
            opts.onRetry(attempt)
          } catch {
            /* 呈现层的错误不影响请求 */
          }
        }
        return opts?.control?.budget
          ? this.generateBudgeted(request, opts, opts.control)
          : this.doGenerateContent(request, opts)
      },
      '内容生成',
      {
        provider: this.type,
        model: this.config.model,
        promptLength: request.prompt.length
      },
      opts?.signal,
      opts?.control
    )
    if (isTruncatedFinishReason(result.finishReason)) {
      logger.warn(`[AI服务] ${this.name} 输出被长度上限截断 (finishReason=${result.finishReason})`)
      return { ...result, truncated: true }
    }
    return result
  }

  async testConnection(): Promise<{ success: boolean; error?: string }> {
    try {
      const response = await this.generateContent({
        prompt: 'Hello, this is a test message. Please respond with "OK".',
        temperature: 0.1
      })
      return {
        success: response.content.length > 0
      }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  /** 同一 provider（类型 + 接口地址）共享 429 冷却 */
  protected get cooldownKey(): string {
    return `${this.type}|${this.config.apiUrl ?? ''}`
  }

  /**
   * 带重试的执行包装器：
   * - 只对 408/429/5xx/网络错误重试；400/401/403/404/上下文超长立即失败
   * - 429：优先 Retry-After，否则按 baseRetryDelay 指数退避，并设置 provider 级冷却
   * - signal 触发时立即中断等待并抛 AbortError
   */
  protected async executeWithRetry<T>(
    operation: () => Promise<T>,
    operationName: string,
    context?: Record<string, unknown>,
    signal?: AbortSignal,
    control?: RunControl
  ): Promise<T> {
    const maxAttempts = Math.max(1, this.options.maxRetries)

    const waitSignal = control && signal ? AbortSignal.any([signal, control.signal]) : control?.signal ?? signal
    const wait = async (promise: Promise<void>, done?: () => void) => {
      try { await promise } catch (error) {
        throwIfAborted(signal)
        control?.check()
        throw error
      } finally {
        done?.()
      }
    }
    for (let attempt = 1; ; attempt++) {
      // 其他并发请求刚收到 429：冷却结束前不发出
      const cooldown = getProviderCooldownRemaining(this.cooldownKey)
      await wait(waitProviderCooldown(this.cooldownKey, waitSignal), providerWait(control, 'rate', cooldown))
      control?.check()
      throwIfAborted(signal)

      try {
        if (attempt > 1) {
          logger.info(`[AI服务] ${operationName} - 尝试第 ${attempt} 次`)
        }
        const value = await operation()
        control?.success()
        return value
      } catch (error: unknown) {
        const kind = signal?.aborted ? 'abort' : classifyError(error)
        if (kind === 'abort') throw error

        if (error instanceof DispatchStopped) throw error
        const f = failureFrom(error)
        const message = f.message
        if (fatalReason(f) || f.kind === 'length' || kind === 'fatal' || kind === 'context' || attempt >= maxAttempts) {
          control?.failure(error, this.learnedKey)
          logger.error(`[AI服务] ${operationName} - 失败（${kind}，第 ${attempt} 次）:`, {
            error: message,
            context
          })
          throw error
        }

        const serverDelay = getServerRetryAfterMs(error)
        let delay: number
        if (serverDelay !== undefined) {
          delay = Math.min(serverDelay, RETRY_MAX_DELAY_MS)
        } else if (kind === 'rateLimit') {
          delay = backoffDelay(attempt, this.options.baseRetryDelay)
        } else {
          delay = backoffDelay(attempt, Math.min(this.options.baseRetryDelay, RETRY_TRANSIENT_BASE_MAX_MS))
        }

        if (kind === 'rateLimit') {
          setProviderCooldown(this.cooldownKey, delay)
          logger.warn(`[AI服务] ${operationName} - 触发流量限制，${Math.round(delay / 1000)}秒后重试`)
        } else {
          logger.warn(
            `[AI服务] ${operationName} - 第 ${attempt} 次失败，${Math.round(delay / 1000)}秒后重试:`,
            message
          )
        }
        await wait(abortableSleep(delay, waitSignal), providerWait(control, kind === 'rateLimit' ? 'rate' : 'retry', delay))
      }
    }
  }

  /**
   * 识别流量限制错误
   */
  protected identifyRateLimitError(error: Error): RateLimitError | null {
    return identifyRateLimitError(error, (error as { status?: number }).status, (error as { body?: string }).body)
  }

  /**
   * 重试与分类在本地读取响应体，异常对象只带受限的诊断字段。
   */
  protected async createHttpError(response: Response, label: string): Promise<AIRequestError> {
    const body = await response.text().catch(() => '')
    const retryAfterMs =
      parseRetryAfterHeader(response.headers?.get?.('retry-after')) ?? parseRetryAfterBody(body)
    const evidence = httpEvidence(response, body, this.type === 'ollama')
    // 一些网关用 429 表示超长。沿用原有判据，但不把响应体复制到异常或日志。
    const failure = failureFrom(evidence)
    if (['rate', 'unknown'].includes(failure.kind) &&
        classifyError({ status: response.status, message: body }) === 'context') {
      evidence.code = 'context_length_exceeded'
    }
    return Object.assign(new AIRequestError(
      `${label} API请求失败: ${failureFrom(evidence).message}`,
      { status: response.status, retryAfterMs }
    ), evidence, evidence.source === 'upstream' && failure.kind === 'unknown' && rejectsImageInput(response.status, body)
      ? { imageInputUnsupported: true } : {})
  }

  protected isRunFailure(response: Response, body: string) {
    return !!fatalReason(failureFrom(httpEvidence(response, body, this.type === 'ollama')))
  }

  /** 操作私有的预留，绝不把并发章节、整请求重试或降级前后的用量串到一起。 */
  private async generateBudgeted(request: GenerateContentRequest, opts: AICallOptions, control: RunControl) {
    const reservation: NonNullable<AICallOptions['reservation']> = { estimate: estimateRequest(request) }
    const budget = control.budget!
    let success = false
    try {
      const result = await this.doGenerateContent(request, { ...opts, reservation })
      success = true
      return result
    } finally {
      if (reservation.id !== undefined) {
        try {
          await budget.settle(reservation.id, success ? reservation.usage : null)
        } catch {
          // 结算保存失败：上一次已落盘的预留可保守恢复，已成功的结果仍交给流水线保存。
          control.stop('budget')
        }
      }
    }
  }

  /** 每次实际发出前检查，含流式和参数降级。只有 fetch 本身失败才算无 HTTP 响应。 */
  protected async sendGeneration(url: string, options: RequestInit, opts?: AICallOptions): Promise<Response> {
    throwIfAborted(opts?.signal)
    opts?.control?.check()
    const control = opts?.control
    const reservation = opts?.reservation
    if (control?.budget && reservation) {
      try {
        // 同一 operation 再次发出只能是上一尝试被拒后的参数降级。
        if (reservation.id !== undefined) {
          const id = reservation.id
          delete reservation.id
          delete reservation.usage
          await control.budget.settle(id, null)
          throwIfAborted(opts.signal)
          control.check()
        }
        reservation.id = await control.budget.beforeSend(reservation.estimate, control.pricing)
      } catch (error) {
        throwIfAborted(opts.signal)
        control.stop('budget')
        if (error instanceof DispatchStopped) throw error
        throw new DispatchStopped()
      }
    }
    let sent = false
    const beforeFetch = () => {
      throwIfAborted(opts?.signal)
      // 只有并发后续请求超额时，已经获准的这一笔仍可发出。
      const granted = control?.reason === 'budget' && reservation?.id !== undefined
        && control.budget?.snapshot().stopped === 'limit'
      if (!granted) control?.check()
      sent = true
    }
    try {
      if (opts?.beforeSegmentSend) await opts.beforeSegmentSend()
      if (this.type === 'ollama') beforeFetch() // 直连覆盖了代理包装器
      return await this.fetchWithProxy(url, options, beforeFetch)
    } catch (error) {
      if (!sent) {
        if (control?.budget && reservation?.id !== undefined) {
          const id = reservation.id
          delete reservation.id
          await control.budget.cancelUnsent(id).catch(() => control.stop('budget'))
        }
        throw error
      }
      if (opts?.signal?.aborted || !(error instanceof TypeError || (error instanceof Error && error.name === 'NetworkError'))) throw error
      throw Object.assign(new TypeError('Failed to fetch'), { source: 'network' })
    }
  }

  protected recordTokenUsage(tokens: number): void {
    if (tokens > 0) this.onTokenUsage?.(tokens)
  }

  /**
   * 记录一次调用的真实用量：同时触发总数回调（兼容）与分项回调。
   * 只有总数的响应传 { total }，不要自己拆分。
   */
  protected recordUsage(raw: RawUsage | undefined, opts?: AICallOptions): void {
    const report = buildUsageReport(this.model, raw)
    if (!report) return
    if (opts?.reservation) opts.reservation.usage = report
    this.recordTokenUsage(report.total)
    this.onUsage?.(report)
    reportedUsage(opts?.control, report.total)
  }

  /** 上游接口地址（服务商 baseUrl）。子类可覆盖默认值。 */
  protected get apiUrl(): string {
    return this.config.apiUrl || ''
  }

  /** 服务端按服务商身份注入 base 与凭据。Ollama 覆盖此方法，直接请求本机。 */
  protected async fetchWithProxy(url: string, options: RequestInit, beforeFetch?: () => void): Promise<Response> {
    return proxyFetch(url, options, {
      providerId: this.config.providerId,
      apiBase: this.apiUrl,
      provider: this.config.provider,
      beforeFetch,
    })
  }

  /** 「服务商 + 模型」维度的参数学习表键（跨 provider 实例、整个会话共享） */
  protected get learnedKey(): string {
    return learnedParamsKey(this.config.providerId, this.config.apiUrl, this.model)
  }

  protected get learned(): LearnedParams {
    return getLearnedParams(this.learnedKey)
  }

  protected remember(patch: LearnedParams): void {
    rememberParams(this.learnedKey, patch)
  }

  /** 是否发送 temperature：目录明确不支持、或本会话内已被该模型拒绝过，则不发 */
  protected get wantsTemperature(): boolean {
    return this.config.supportsTemperature !== false && !this.learned.noTemperature
  }

  /** 思考强度：目录明确标注非推理模型、或本会话内已被拒绝过，则不发 */
  protected get effectiveReasoningEffort() {
    if (this.config.supportsReasoning === false || this.learned.noReasoning) return undefined
    return this.config.reasoningEffort
  }

  /** 输出上限：模型元数据推导值，再受本会话学到的服务商真实上限约束 */
  protected resolveOutputCap(promptTokens: number): number | undefined {
    const resolved = resolveMaxOutputTokens(this.config.maxOutputTokens, this.config.contextWindow, promptTokens)
    const cap = this.learned.outputCap
    return resolved && cap ? Math.min(resolved, cap) : resolved
  }

  protected get temperature(): number {
    return this.config.temperature ?? 0.7
  }

  /**
   * 获取模型名称
   */
  protected get model(): string {
    return this.config.model || this.getDefaultModel()
  }

  /**
   * 获取默认模型（子类实现）
   */
  protected abstract getDefaultModel(): string
}
