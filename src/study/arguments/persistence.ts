import { getMany, setMany } from 'idb-keyval'
import { z } from 'zod'
import { openStore, protectedWrite } from '@/services/localData/storage'
import { analysis, type ArgumentChapter, matchSummary } from './cards'

const artifact = analysis.extend({
  bookKey: z.string(), key: z.string(), model: z.string(), template: z.string(),
  sources: z.array(z.strictObject({ title: z.string(), hash: z.string() })),
})
export type ArgumentArtifact = z.infer<typeof artifact>

const store = () => openStore('juhua-arguments')
const latest = (bookKey: string) => 'latest:' + bookKey

/** 精确版本优先。另存最新版本，供换模型或重做章节后对照。 */
export async function readArguments(input: { key: string; bookKey: string; chapters: ArgumentChapter[] }) {
  const rows = await getMany([input.key, latest(input.bookKey)], store())
  for (const row of rows) {
    const parsed = artifact.safeParse(row)
    if (!parsed.success || parsed.data.bookKey !== input.bookKey) continue
    const data = parsed.data
    if (data.key === input.key && data.cards.some(card =>
      card.items.some(ref => !matchSummary(ref, data.sources, input.chapters)))) continue
    return data
  }
  return null
}

/** 两个键同一笔事务提交，额度不足或取消时不破坏上次成功的版本。 */
export function saveArguments(data: ArgumentArtifact, signal: AbortSignal) {
  return protectedWrite(() => {
    signal.throwIfAborted()
    return setMany([[data.key, data], [latest(data.bookKey), data]], store())
  })
}
