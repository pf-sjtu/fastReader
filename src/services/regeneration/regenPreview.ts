/**
 * 单章重生成的流式预览状态（add-streaming-output）：只用于呈现。
 * 旧总结一直留在结果里，直到最终结果（清理 + 质量闸 + 富内容块修复之后）一次性写入；
 * 预览在动作结束（成功 / 失败 / 取消）时移除。同一时间只有一章在重生成。
 */
import { create } from 'zustand'
import { createThrottle } from '@/services/ai/streamPreview'
import type { ChapterStreamEvent } from '@/services/pipeline/bookPipeline'

export type RegenPreviewPhase = 'generating' | 'rewriting' | 'retrying' | 'repairing'

export interface RegenPreview {
  chapterId: string
  phase: RegenPreviewPhase
  /** 累积原始文本（界面用 cleanStreamPreview 清洗） */
  text: string
}

export const useRegenPreviewStore = create<{ preview: RegenPreview | null }>(() => ({ preview: null }))

export interface RegenPreviewSink {
  onChapterStream: (event: ChapterStreamEvent) => void
  end: () => void
}

export function startRegenPreview(chapterId: string): RegenPreviewSink {
  const set = (phase: RegenPreviewPhase, text: string) => useRegenPreviewStore.setState({ preview: { chapterId, phase, text } })
  // base：增量到来时显示的阶段（首轮生成 / 定向重写）；retrying 只持续到下一段增量
  let base: Extract<RegenPreviewPhase, 'generating' | 'rewriting'> = 'generating'
  let last = ''
  const throttle = createThrottle<string>((text) => {
    last = text
    set(base, text)
  })
  set('generating', '')
  return {
    onChapterStream(e) {
      if (e.phase === 'generating') return throttle.push(e.text)
      if (e.phase === 'repairing') {
        // 修复期间保持预览，只换标记
        throttle.flush()
        return set('repairing', last)
      }
      // 定向重写 / 整请求重试：预览清空重来
      throttle.cancel()
      if (e.phase === 'rewriting') base = 'rewriting'
      last = ''
      set(e.phase, '')
    },
    end() {
      throttle.cancel()
      if (useRegenPreviewStore.getState().preview?.chapterId === chapterId) useRegenPreviewStore.setState({ preview: null })
    },
  }
}
