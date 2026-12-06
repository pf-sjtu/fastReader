/**
 * 问书的流式呈现（add-streaming-output）：把 provider 的增量回调节流后写进这一轮的 `partial`。
 * 只改呈现：最终回答仍是 askBook 的返回值，完成后一次性替换预览；取消时保留已显示的部分。
 */
import type { AICallOptions } from '@/services/ai/types'
import { createThrottle } from '@/services/ai/streamPreview'

export interface AskLivePatch {
  /** 到目前为止的累积原始文本（未清洗；界面用 cleanStreamPreview 渲染） */
  partial?: string
  /** 流中断后整请求重试中：预览已清空 */
  retrying?: boolean
}

export interface AskStream {
  opts: Pick<AICallOptions, 'onDelta' | 'onRetry'>
  /** 完成 / 失败：丢掉还没渲染的预览，不能把旧预览写回去 */
  stop(): void
  /** 取消：把最新收到的部分文字立刻落定 */
  settle(): void
}

export function createAskStream(patch: (p: AskLivePatch) => void): AskStream {
  const preview = createThrottle<string>((raw) => patch({ partial: raw, retrying: false }))
  return {
    opts: {
      onDelta: (raw) => preview.push(raw),
      onRetry: () => {
        preview.cancel()
        patch({ partial: '', retrying: true })
      },
    },
    stop: () => preview.cancel(),
    settle: () => preview.flush(),
  }
}
