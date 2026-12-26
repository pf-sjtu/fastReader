import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { RunBudgetDialog } from '@/components/sections/RunEstimateNote'
import { parseRunLimit, type RunBudgetState, type RunLimitDraft } from '@/services/runBudget'
import type { PipelineEstimate } from '@/services/runEstimate'
import { setRunDepths } from '@/services/extractionDepth'
import type { RunConfig } from '@/services/runConfig'

// 选章和开跑之间可能有旧提取规则确认框。按 File 实例保留至下一次明确选章，不写共享状态。
const setups = new WeakMap<File, { draft?: RunLimitDraft; estimate: PipelineEstimate; config?: RunConfig }>()

export function prepareRunSetup(file: File, estimate: PipelineEstimate, draft?: RunLimitDraft, config?: RunConfig) {
  setRunDepths(file, config?.depths)
  setups.set(file, { draft, estimate, config })
}

export function getRunLimitDraft(file: File): RunLimitDraft | undefined {
  return setups.get(file)?.draft
}

function estimateInputs(config: RunConfig) {
  const { binding, processingOptions, pricing, readingPurpose, customPrompt } = config
  return JSON.stringify([binding, processingOptions, pricing, readingPurpose, customPrompt, config.depthVersion, config.depths])
}

export class RunSetupError extends Error {}

export function takeRunSetup(file: File, pricingKnown: boolean, current?: RunConfig, restart = false) {
  const setup = setups.get(file)
  if (setup?.config && current && estimateInputs(setup.config) !== estimateInputs(current)) {
    if (restart && !setup.draft?.value.trim()) return { limit: undefined, estimate: undefined }
    throw new RunSetupError('确认期间处理设置已变化，请返回选章页核对新预估。')
  }
  const limit = parseRunLimit(setup?.draft, pricingKnown)
  if (limit === null) throw new RunSetupError('费用单位或上限已变化，请返回选章页重新填写')
  return { limit, estimate: setup?.estimate }
}

/** 选章页在运行期间已经卸载。对话框跟随本轮信号，换书或取消时解除等待并移除。 */
export function askRunBudget(state: RunBudgetState, remaining: number, signal?: AbortSignal): Promise<number | null> {
  if (signal?.aborted) return Promise.resolve(null)
  return new Promise(resolve => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const abort = () => finish(null)
    let done = false
    function finish(amount: number | null) {
      if (done) return
      done = true
      signal?.removeEventListener('abort', abort)
      queueMicrotask(() => {
        root.unmount()
        host.remove()
        resolve(amount)
      })
    }
    signal?.addEventListener('abort', abort, { once: true })
    root.render(createElement(RunBudgetDialog, { state, remaining, onContinue: finish, onFinish: abort }))
  })
}
