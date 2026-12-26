import { readPlainBook } from './readPlainBook'

type Extraction = Awaited<ReturnType<typeof readPlainBook>>

/** 大书才承担 Worker 启动与章节回传开销。File 只做结构化克隆，失败时仍可重读。 */
const WORKER_BYTES = 8 * 1024 * 1024

export async function extractPlainBook(file: File, signal: AbortSignal): Promise<Extraction> {
  signal.throwIfAborted()
  if (file.size >= WORKER_BYTES && typeof Worker !== 'undefined') {
    try {
      const worker = new Worker(new URL('./plainBookWorker.ts', import.meta.url), { type: 'module' })
      let cancel: () => void
      try {
        const result = await new Promise<Extraction | null>((resolve) => {
          cancel = () => resolve(null)
          signal.addEventListener('abort', cancel, { once: true })
          worker.onmessage = (event: MessageEvent<Extraction | null>) => resolve(event.data)
          worker.onerror = (event) => {
            event.preventDefault()
            resolve(null)
          }
          worker.onmessageerror = cancel
          worker.postMessage(file)
        })
        signal.throwIfAborted()
        if (result) return result
      } finally {
        signal.removeEventListener('abort', cancel!)
        worker.onmessage = worker.onerror = worker.onmessageerror = null
        worker.terminate()
      }
    } catch {
      // 创建、加载或发送失败走兼容路径；用户切书绝不能触发重算。
      signal.throwIfAborted()
    }
  }
  return readPlainBook(file, signal)
}
