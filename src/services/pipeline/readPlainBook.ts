import { safeRunPreflight } from '../preflight/report'
import { plainBookTitle, readPlainText, splitPlainText } from './plainText'

/** 单书两条执行路径共用解码、切章与预检，分段用时供离线浏览器基准核算。 */
export async function readPlainBook(file: File, signal?: AbortSignal) {
  const start = performance.now()
  const text = await readPlainText(file)
  signal?.throwIfAborted()
  const chapters = text.trim() ? splitPlainText(text, plainBookTitle(file.name)) : []
  const parsed = performance.now()
  const report = chapters.length ? safeRunPreflight({ chapters, format: 'text' }) : null
  return { chapters, report, parseMs: parsed - start, preflightMs: performance.now() - parsed }
}
