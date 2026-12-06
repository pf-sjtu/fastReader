/**
 * 扫描页识别结果的数据形态与合并规则（纯函数，无 IO）。
 *
 * 页键 = 内容指纹 + 页码 + 模型 + 识别提示词哈希 + 渲染档位。内容指纹由信封的 `inputsFp` 承载
 * （一本书一个），所以记录里只存后三项；同一页可以并存多条（换了模型 / 提示词 / 档位）。
 * **同一键的文本一经写入不再改写**：合并时同键取先写入的一份，章节缓存因此永远对得上。
 */

export interface OcrKey {
  model: string
  promptHash: string
  profile: string
}

export interface OcrPageRecord extends OcrKey {
  text: string
  /** 写入时间（毫秒）；同键冲突时取更早的 */
  at: number
}

/** 信封 data：页码（字符串，从 1 起）→ 该页各键的识别结果 */
export interface OcrBook {
  pages: Record<string, OcrPageRecord[]>
}

export const emptyOcrBook = (): OcrBook => ({ pages: {} })

export const sameKey = (a: OcrKey, b: OcrKey) => a.model === b.model && a.promptHash === b.promptHash && a.profile === b.profile

export function findPage(book: OcrBook, page: number, key: OcrKey): OcrPageRecord | undefined {
  return book.pages[String(page)]?.find((r) => sameKey(r, key))
}

/** 加一页；同键已存在时原样返回（不改写） */
export function addPage(book: OcrBook, page: number, rec: OcrPageRecord): OcrBook {
  const list = book.pages[String(page)] ?? []
  if (list.some((r) => sameKey(r, rec))) return book
  return { pages: { ...book.pages, [String(page)]: [...list, rec] } }
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** 外部读到的数据逐条清洗：页码必须是正整数，字段类型不对的记录丢弃 */
export function sanitizeOcrBook(raw: unknown): OcrBook {
  const out: OcrBook = { pages: {} }
  const pages = isRecord(raw) && isRecord(raw.pages) ? raw.pages : {}
  for (const [page, list] of Object.entries(pages)) {
    if (!/^[1-9]\d*$/.test(page) || !Array.isArray(list)) continue
    const recs = list.filter(
      (r): r is OcrPageRecord =>
        isRecord(r) && typeof r.text === 'string' && typeof r.model === 'string' && typeof r.promptHash === 'string' && typeof r.profile === 'string' && typeof r.at === 'number'
    )
    if (recs.length) out.pages[page] = recs.map(({ text, model, promptHash, profile, at }) => ({ text, model, promptHash, profile, at }))
  }
  return out
}

/**
 * 合并两份：按页、按键取并集；同键两边都有时取 `at` 更早的（先写入者胜）。
 * changedLocal：合并结果比本机多了东西；changedRemote：比云端多了东西（需要写回）。
 */
export function mergeOcrBooks(local: OcrBook, remote: OcrBook): { book: OcrBook; changedLocal: boolean; changedRemote: boolean } {
  const pages: Record<string, OcrPageRecord[]> = {}
  let changedLocal = false
  let changedRemote = false
  for (const page of new Set([...Object.keys(local.pages), ...Object.keys(remote.pages)])) {
    const merged: OcrPageRecord[] = []
    const l = local.pages[page] ?? []
    const r = remote.pages[page] ?? []
    for (const rec of [...l, ...r]) {
      const i = merged.findIndex((m) => sameKey(m, rec))
      if (i < 0) merged.push(rec)
      else if (rec.at < merged[i].at) merged[i] = rec
    }
    pages[page] = merged
    const same = (side: OcrPageRecord[]) =>
      side.length === merged.length && merged.every((m) => side.some((s) => sameKey(s, m) && s.at === m.at && s.text === m.text))
    if (!same(l)) changedLocal = true
    if (!same(r)) changedRemote = true
  }
  return { book: { pages }, changedLocal, changedRemote }
}

/** 当前键覆盖了哪些页 */
export function coveredPages(book: OcrBook, key: OcrKey, pages: readonly number[]): Map<number, string> {
  const out = new Map<number, string>()
  for (const p of pages) {
    const rec = findPage(book, p, key)
    if (rec) out.set(p, rec.text)
  }
  return out
}

/** 别的键（换过模型等）能完整覆盖这些页的，按模型列出——用来提示「已有模型 A 的结果，可直接使用」 */
export function alternativeKeys(book: OcrBook, key: OcrKey, pages: readonly number[]): OcrKey[] {
  if (!pages.length) return []
  const keys: OcrKey[] = []
  for (const rec of book.pages[String(pages[0])] ?? []) {
    if (sameKey(rec, key) || keys.some((k) => sameKey(k, rec))) continue
    if (pages.every((p) => findPage(book, p, rec))) keys.push({ model: rec.model, promptHash: rec.promptHash, profile: rec.profile })
  }
  return keys
}
