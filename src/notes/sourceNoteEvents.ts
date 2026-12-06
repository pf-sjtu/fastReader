/**
 * 原文面板（App 的对照栏里）→ 阅读工作台：「批注」后打开笔记页签。
 * 两者隔着 App / PreviewPanel 两层，用窗口事件传递，与 `juhua:trace-find-summary` 同一做法。
 */
export const OPEN_NOTES_EVENT = 'juhua:open-notes'

export function dispatchOpenNotes(): void {
  window.dispatchEvent(new CustomEvent(OPEN_NOTES_EVENT))
}
