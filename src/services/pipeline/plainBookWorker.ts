import { readPlainBook } from './readPlainBook'

// 仅接收用户选中的本地 File。不跨线程传递解析器、共享配置或 AbortSignal。
self.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    self.postMessage(await readPlainBook(data))
  } catch {
    // 主线程可重读同一 File，沿用原来的错误处理。
    self.postMessage(null)
  }
}
