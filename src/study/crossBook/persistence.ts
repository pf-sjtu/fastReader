import { createStore, get, setMany } from 'idb-keyval'
import { paidWrite } from '@/services/localData/status'
import { z } from 'zod'
import { fnv1a, loadArtifactResult, syncContextFor, writeArtifact, type ArtifactEnvelope, type ArtifactLoad, type SyncContext } from '@/services/artifacts'
import type { IndexedBook } from '@/services/crossBook/record'
import { libraryScopeOf } from '@/services/library/libraryIO'
import { normalizeSearchText } from '@/services/search/fold'
import { webdavService } from '@/services/webdavService'
import { useConfigStore } from '@/stores/configStore'
import { sourceBook } from './citations'
import { parseCompare } from './compare'
import type { CrossStudyMode } from './scope'

export const normalizeStudyQuery = (query: string) => normalizeSearchText(query).trim()
const scopeIds = (books: readonly { id: string }[]) => books.map(({ id }) => id).sort()
export const compareIdentity = (query: string, books: readonly { id: string }[]) => JSON.stringify([normalizeStudyQuery(query), scopeIds(books)])
export const compareBookKey = (identity: string) => `cross:${fnv1a(identity)}`
export const inputsFingerprint = (books: readonly { id: string; hash: string }[]) => fnv1a(JSON.stringify(
  books.map(({ id, hash }) => `${id}:${hash}`).sort(),
))

const studyData = z.strictObject({
  identity: z.string(), cacheKey: z.string(), output: z.string().trim().min(1),
  sources: z.array(sourceBook),
})
export type StudyData = z.infer<typeof studyData>
export type CompareEnvelope = ArtifactEnvelope<StudyData>

export function changedBooks(saved: readonly StudyData['sources'][number][], current: readonly IndexedBook[]) {
  const oldHash = new Map(saved.map((source) => [source.id, source.hash]))
  return current.filter((book) => oldHash.has(book.id) && oldHash.get(book.id) !== book.contentHash).map((book) => book.title)
}

let db: ReturnType<typeof createStore> | undefined
const store = () => (db ??= createStore('juhua-cross-study', 'results'))
const exactKey = (scope: string, mode: CrossStudyMode, key: string) => [scope, mode, 'exact', key]
const latestKey = (scope: string, identity: string) => [scope, 'compare', 'latest', identity]

export async function readLocal(scope: string, mode: CrossStudyMode, key: string, identity: string) {
  try {
    const [exact, latest] = await Promise.all([
      get<StudyData>(exactKey(scope, mode, key), store()),
      mode === 'compare' ? get<CompareEnvelope>(latestKey(scope, identity), store()) : undefined,
    ])
    return { exact: exact?.identity === identity && exact.cacheKey === key ? studyData.safeParse(exact).data : undefined, latest }
  } catch {
    return {}
  }
}

export async function saveLocal(scope: string, mode: CrossStudyMode, data: StudyData, env?: CompareEnvelope) {
  try {
    const rows: [IDBValidKey, unknown][] = [[exactKey(scope, mode, data.cacheKey), data]]
    if (env) rows.push([latestKey(scope, data.identity), env])
    await paidWrite('cross:' + data.cacheKey, () => setMany(rows, store()))
    return true
  } catch {
    return false
  }
}

export function isCurrentScope(scope: string) {
  const { webdavConfig } = useConfigStore.getState()
  return webdavConfig.enabled && libraryScopeOf(webdavConfig).scopeKey === scope
}

export async function compareContext(scope: string, bookKey: string): Promise<SyncContext | null> {
  if (!isCurrentScope(scope)) return null
  if (!webdavService.isInitialized()) {
    const init = await webdavService.initialize(useConfigStore.getState().webdavConfig, { readOnly: true })
    if (!init.success || !isCurrentScope(scope)) return null
  }
  return syncContextFor(bookKey)
}

export async function loadCompare(identity: string, ctx: SyncContext | null): Promise<ArtifactLoad<StudyData>> {
  if (!ctx) return { status: 'error', error: 'offline' }
  const remote = await loadArtifactResult<unknown>('compare', ctx)
  if (remote.status !== 'ok') return remote
  const parsed = studyData.safeParse(remote.env.data)
  const data = parsed.data
  if (!data || data.identity !== identity || compareIdentity(remote.env.title, data.sources) !== identity ||
    remote.env.inputsFp !== inputsFingerprint(data.sources) || !parseCompare(data.output, data.sources)) {
    return { status: 'bad', reason: 'invalid-compare' }
  }
  return { ...remote, env: { ...remote.env, data } }
}

export type CompareSync = 'cloud' | 'local' | 'newer' | 'protected'

export async function publishCompare(
  env: CompareEnvelope,
  ctx: SyncContext | null,
  known: ArtifactLoad<StudyData>,
  opts?: { allowReplace?: boolean },
): Promise<CompareSync> {
  if (known.status === 'newer') return 'newer'
  if (known.status === 'bad') return 'protected'
  if (known.status === 'ok') {
    if (known.env.data.cacheKey === env.data.cacheKey) return 'cloud'
    if (!opts?.allowReplace) return 'protected'
    // 显式重生成允许对已验证且带强 ETag 的健康旧版执行 If-Match 替换；缺 ETag / 412 仍保护云端
    const replaced = await writeArtifact(env, ctx, known, { allowReplaceCompare: true })
    if (replaced === 'saved') return 'cloud'
    return replaced === 'conflict' ? 'protected' : 'local'
  }
  if (known.status !== 'missing') return 'local'
  const saved = await writeArtifact(env, ctx, known)
  if (saved === 'saved') return 'cloud'
  if (saved !== 'conflict') return 'local'
  const after = await loadCompare(env.data.identity, ctx)
  if (after.status === 'newer') return 'newer'
  return after.status === 'ok' || after.status === 'bad' ? 'protected' : 'local'
}
