/**
 * 原文索引的构建 Worker：一次收一章，回一章（类型数组按转移传回，不复制）。
 * 纯 CPU 工作，不发任何网络请求。
 */
import { buildChapterIndex } from './build'

interface WorkerScope {
  onmessage: ((e: MessageEvent<{ id: string; content: string }>) => void) | null
  postMessage(message: unknown, transfer: Transferable[]): void
}

const scope = self as unknown as WorkerScope

scope.onmessage = (e) => {
  const { id, content } = e.data
  const index = buildChapterIndex(content)
  scope.postMessage({ id, index }, [index.offsets.buffer, index.postings.buffer, index.blockLens.buffer])
}
