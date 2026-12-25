import type { AIProviderConfig, PromptConfig, WebDAVConfig } from '../../stores/types'
import type { BatchProcessingConfig } from '../../stores/batchQueueState'
import { chapterHash } from '../source/chapterHash'
import { webdavTargetKey } from '../webdavProxyUtils'
import { providerScope } from './providerIdentity'

export const BATCH_CONFIG_MISMATCH = '批量来源或配置需要确认，请在队列中核对后继续'

// 入队后可以立即启动或写回，必须同步完成比较用的指纹。先转义以免 chapterHash
// 合并空白，尤其是用户名、目录及提示词。实际网络请求仍由服务端核对 SHA-256。
const fingerprint = (kind: string, value: string) => chapterHash(kind, encodeURIComponent(value))

export function batchSourceTarget(config: Pick<WebDAVConfig, 'serverUrl' | 'username' | 'syncPath'>): string {
  return fingerprint('dav', webdavTargetKey(config))
}

export interface BatchRunBinding {
  readonly sourceTarget: string
  readonly runConfigSummary: Readonly<{
    provider: string
    model: string
    temperature: number
    reasoningEffort: NonNullable<AIProviderConfig['reasoningEffort']>
    parameters: string
    prompts: string
  }>
}

/** 共享队列只保留可展示的模型参数和指纹，不写基址、用户名、凭据或模板。 */
export function batchRunBinding(state: {
  aiConfig: AIProviderConfig
  promptConfig: PromptConfig
  webdavConfig: WebDAVConfig
}): BatchRunBinding {
  const { aiConfig: ai, promptConfig: p, webdavConfig } = state
  return Object.freeze({
    sourceTarget: batchSourceTarget(webdavConfig),
    runConfigSummary: Object.freeze({
      provider: fingerprint('provider', providerScope(ai)),
      model: ai.model,
      temperature: ai.temperature,
      reasoningEffort: ai.reasoningEffort ?? 'auto',
      parameters: fingerprint('parameters', JSON.stringify([
        ai.maxOutputTokens, ai.contextWindow, ai.supportsTemperature !== false, ai.supportsReasoning !== false,
      ])),
      prompts: fingerprint('prompts', JSON.stringify([
        p.chapterSummary.fiction, p.chapterSummary.nonFiction, p.mindmap.chapter, p.mindmap.arrow,
        p.mindmap.combined, p.connectionAnalysis, p.overallSummary,
      ])),
    }),
  })
}

type SummaryField = keyof BatchRunBinding['runConfigSummary']
export type BatchConfigCheck =
  | { kind: 'match' | 'source_changed' | 'legacy' }
  | { kind: 'config_changed'; changes: SummaryField[] }

/** 目标优先于旧项确认；已有目标的旧项也绝不能换绑。 */
export function compareBatchConfig(item: Partial<BatchRunBinding>, current: BatchRunBinding): BatchConfigCheck {
  if (item.sourceTarget !== undefined && item.sourceTarget !== current.sourceTarget) return { kind: 'source_changed' }
  if (!item.sourceTarget || !item.runConfigSummary) return { kind: 'legacy' }
  const fields = Object.keys(current.runConfigSummary) as SummaryField[]
  const changes = fields.filter((key) => item.runConfigSummary?.[key] !== current.runConfigSummary[key])
  return changes.length ? { kind: 'config_changed', changes } : { kind: 'match' }
}

/** 队列保留每批自己的切章、费用上限等选项，不引用仍可修改的表单对象。 */
export function freezeBatchConfig(config: BatchProcessingConfig): BatchProcessingConfig {
  return Object.freeze({
    ...config,
    ...(config.extractionOptions && { extractionOptions: Object.freeze({ ...config.extractionOptions }) }),
    ...(config.costLimit && { costLimit: Object.freeze({ ...config.costLimit }) }),
  })
}
