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
  /** 书身份（`bookKeyOf`）：章 id 在不同书之间会撞（chapter-3），只按 id 认领会把 A 书的预览显示到 B 书上 */
  bookKey: string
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

/** 当前书的这一章是否有预览（面板只认领同一本书的） */
export function previewFor(preview: RegenPreview | null, bookKey: string | null | undefined, chapterId: string): RegenPreview | null {
  return preview && bookKey && preview.bookKey === bookKey && preview.chapterId === chapterId ? preview : null
}

/** 换书时调用：丢掉不属于当前书的预览（旧书的动作还在跑也不会再显示，见 previewFor） */
export function clearRegenPreviewExcept(bookKey: string | null): void {
  const cur = useRegenPreviewStore.getState().preview
  if (cur && cur.bookKey !== bookKey) useRegenPreviewStore.setState({ preview: null })
}

export function startRegenPreview(bookKey: string, chapterId: string): RegenPreviewSink {
  const mine = (p: RegenPreview | null) => !!p && p.bookKey === bookKey && p.chapterId === chapterId
  let ended = false
  const set = (phase: RegenPreviewPhase, text: string) => {
    if (!ended) useRegenPreviewStore.setState({ preview: { bookKey, chapterId, phase, text } })
  }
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
      ended = true
      throttle.cancel()
      if (mine(useRegenPreviewStore.getState().preview)) useRegenPreviewStore.setState({ preview: null })
    },
  }
}
