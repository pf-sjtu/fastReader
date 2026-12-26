import { createStore, del, getMany, set } from 'idb-keyval'
import { protectedWrite } from '@/services/localData/storage'
import { chapterHash } from '@/services/source/chapterHash'
import { TRACE_VERSION } from '@/services/traceback/traceStore'
import { inspectChapter, type Finding, type QualityInput } from './check'

/** 规则、切分或忽略项的编号方式改变时升级。JSON 保留 Markdown 的换行与缩进。 */
export const QUALITY_VERSION = 2
export function qualityKey(input: QualityInput, version = QUALITY_VERSION) {
  const { title, summary, meta, source } = input
  const fp = (value: unknown) => chapterHash('', JSON.stringify(value).replace(/ /g, '\\u0020'))
  return [version, TRACE_VERSION, fp([title, summary, meta]), fp([source?.id, source?.content, source?.startPage, source?.endPage])].join(':')
}

export interface QualityReport {
  key: string
  findings: Finding[]
}

// 只缓存当前书的检查结果。切书后不长期保留原文片段。
export function chapterReview(input: QualityInput, previous?: QualityReport, version = QUALITY_VERSION): QualityReport {
  const key = qualityKey(input, version)
  return previous?.key === key ? previous : { key, findings: inspectChapter(input) }
}

let kv: ReturnType<typeof createStore> | undefined
function store() {
  return kv ??= createStore('juhua-quality-review', 'ignored')
}

/** 忽略按书、章、这版输入和单条提示隔离，落盘只有指纹和布尔值。 */
export function ignoreKey(book: string, chapter: string, report: QualityReport, index: number) {
  return chapterHash('', JSON.stringify([book, chapter, report.key, index]))
}

export async function readIgnored(keys: string[]) {
  const flags = keys.length ? await getMany(keys, store()) : []
  return new Set(keys.filter((_, i) => flags[i] === true))
}

export async function markIgnored(key: string, ignored: boolean) {
  return protectedWrite(() => ignored ? set(key, true, store()) : del(key, store()))
}
