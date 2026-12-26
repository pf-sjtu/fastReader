/**
 * 「看这段的总结」：原文阅读器（在 App 的对照栏里）→ 阅读工作台（持有溯源结果与正文容器）。
 * 两者之间隔着 App / PreviewPanel 两层，用窗口事件传递，与 `juhua:font-scale` 同一做法。
 */
export const TRACE_FIND_EVENT = 'juhua:trace-find-summary'

export interface TraceFindDetail {
  /** 原文章 id */
  sourceChapterId: string
  /** 原文里选中的文字 */
  text: string
}

export function dispatchFindSummary(sourceChapterId: string, text: string): void {
  window.dispatchEvent(new CustomEvent<TraceFindDetail>(TRACE_FIND_EVENT, { detail: { sourceChapterId, text } }))
}

/** 原文渲染完毕后，问书返回可取消旧的定位并接管滚动恢复。 */
export const SOURCE_VIEWPORT_EVENT = 'juhua:source-viewport'
