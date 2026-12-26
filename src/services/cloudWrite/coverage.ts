import i18n from '@/i18n'
import { isUsableText } from '@/utils/resultStatus'
import { parseUnifiedMarkdown, stripMetadataFromContent } from '../metadataFormatter'
import { parseMetaSidecar } from '../pipeline/metaSidecar'
import { compareSource } from '../source/identity'
import { titlesCompatible } from '../source/chapterMatch'
import { parseChapterHashes, resultHash } from './hashes'
import { accepts, partsOf, pathOf, type Packet, type Parts } from './parts'
import type { WritebackIO } from './io'

function inspect(md: string) {
  const { metadata, data } = parseUnifiedMarkdown(md)
  const valid = data.chapters.flatMap(({ summary }, index) =>
    isUsableText(summary.trim()) && summary.trim() !== '（暂无总结）' ? [index] : [])
  return {
    metadata, valid, chapters: data.chapters,
    connections: isUsableText(data.connections), overall: isUsableText(data.overallSummary),
    charts: !!data.charts || !!partsOf(md)?.charts,
  }
}

/** 只认与这份 MD 登记相符且逐章可定位的原文标识。编号标题和数组序号都不能代表原文章。 */
async function coveredIds(md: string, data: Parts, info: ReturnType<typeof inspect>) {
  if (!await accepts(md, 'meta', data.meta) || !await accepts(md, 'hash', data.hash)) return
  const meta = parseMetaSidecar(data.meta)
  const hashes = parseChapterHashes(data.hash)
  if (!meta || !hashes?.v2 || meta.count !== info.chapters.length || hashes.count !== meta.count) return
  const byIndex = new Map(meta.chapters.map(c => [c.index, c]))
  const byHash = new Map(hashes.chapters.map(c => [c.index, c]))
  if (byIndex.size !== meta.chapters.length || byHash.size !== hashes.chapters.length) return
  // 编号模式不显示原章名，仍须两份登记指向同一原章，且结果哈希匹配当前位置的正文。
  const numbered = info.chapters.every((c, i) => c.title === `第${String(i + 1).padStart(2, '0')}章`)
  const results = await Promise.all(info.valid.map(i => resultHash(info.chapters[i].summary)))
  const ids = new Set<string>()
  for (const [pos, i] of info.valid.entries()) {
    const entry = byIndex.get(i)
    const hash = byHash.get(i)
    if (!entry?.source || !hash || hash.legacy || hash.sourceId !== entry.source.id || hash.result !== results[pos] ||
        !titlesCompatible(hash.title, entry.title) || (!numbered && !titlesCompatible(info.chapters[i].title, entry.title))) return
    ids.add(JSON.stringify([entry.source.id, entry.source.hash, hash.hash]))
  }
  if (ids.size === info.valid.length) return ids
}

/** 仅用于整书替换。局部写回已有独立的读、合并、条件提交路径。 */
export async function checkCoverage(io: WritebackIO, path: string, md: string, next: Packet) {
  const old = inspect(md)
  const current = inspect(next.md)
  const before = old.valid.length, after = current.valid.length
  const lost = (['connections', 'overall', 'charts'] as const).filter(k => old[k] && !current[k])
  const incomplete = next.incomplete || current.metadata?.isPartial || current.metadata?.skippedChapters ||
    after < current.chapters.length || after < (current.metadata?.selectedChapterCount ?? 0)
  const detail = [i18n.t('cloudWrite.coverage', { before, after })]
  if (lost.length) detail.push(i18n.t('cloudWrite.lostSteps', { steps: lost.map(k => i18n.t(`cloudWrite.${k}`)).join(' / ') }))
  if (incomplete && (before || old.overall || old.connections || old.charts)) detail.push(i18n.t('cloudWrite.incomplete'))
  const registered = partsOf(md)
  // 旧端只补充登记且正文逐字不变时，原有内容没有减少。
  if (before && after >= before && (registered || stripMetadataFromContent(md) !== stripMetadataFromContent(next.md))) {
    let covered = false
    if (registered?.meta && registered.hash && next.data.meta && next.data.hash && compareSource(current.metadata ?? {}, old.metadata) === 'same') {
      const [meta, hash] = await Promise.all([io.read(pathOf(path, 'meta')), io.read(pathOf(path, 'hash'))])
      if (meta.status === 'changed' || hash.status === 'changed') return { status: 'changed' } as const
      if (meta.status === 'error' || hash.status === 'error') return { status: 'failed' } as const
      if (meta.status === 'ok' && hash.status === 'ok') {
        const prior = await coveredIds(md, { meta: meta.text, hash: hash.text }, old)
        const incoming = await coveredIds(next.md, next.data, current)
        covered = !!prior && !!incoming && [...prior].every(id => incoming.has(id))
      }
    }
    if (!covered) detail.push(i18n.t('cloudWrite.uncertain'))
  }
  return { status: 'ok', warning: before > after || detail.length > 1 ? detail.join('\n') : undefined } as const
}
