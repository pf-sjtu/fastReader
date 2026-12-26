import { AIService } from '@/services/ai'
import { useConfigStore } from '@/stores/configStore'
import { logger } from '@/lib/logger'
import { createUsageHandler } from '@/services/usage/recorder'
import { idbBackend, emptyStudyData, isStudyStale, legacyStudyKeyOf, mergeStudyData, migrateLegacyFp, sanitizeStudyData, staleParts as stalePartsOf, studyEnvelopeFp, studyKeyOf, type StudyBackend, type StudyData } from './persistence'
import {
  artifactTarget,
  bookKeyOf,
  buildEnvelope,
  isInputsStale,
  loadArtifactResult,
  saveArtifact,
  syncContextFor,
  writeArtifact,
  type ArtifactEnvelope,
  type ArtifactKind,
  type ArtifactLoad,
  type SyncContext,
} from '@/services/artifacts'
import { createArtifactOutbox } from '@/services/artifacts/outbox'
import { protectEdit } from '@/services/localData/status'
import { readPendingStudy } from '@/services/localData/pending'
import type { StudyState, StudySyncState } from './studyStoreTypes'

/** 云端写回节流：连点重新生成 / 连答几题不必写几次 WebDAV */
export const STUDY_SYNC_DEBOUNCE_MS = 2000

/** 信封同步的可替换依赖（单测注入内存实现） */
export interface StudyArtifactSync {
  ctx(bookKey: string): SyncContext | null
  /** 读结果要能区分「云端没有」与「读失败」：后者不能拿本机那份去覆盖 */
  load<T>(kind: ArtifactKind, ctx: SyncContext): Promise<ArtifactLoad<T>>
  save<T>(env: ArtifactEnvelope<T>, ctx: SyncContext, known?: ArtifactLoad<unknown> | null): Promise<boolean>
}

const defaultArtifactSync: StudyArtifactSync = {
  ctx: (bookKey) => syncContextFor(bookKey),
  load: loadArtifactResult,
  save: saveArtifact,
}

/** 可替换的外部依赖（单测注入） */
export const studyDeps: { createAI: () => AIService; backend: StudyBackend; artifacts: StudyArtifactSync; now: () => number } = {
  createAI: () => {
    const { aiConfig, aiServiceOptions } = useConfigStore.getState()
    const source = bookMeta
    const binding = generation
    return new AIService(aiConfig, () => useConfigStore.getState().promptConfig, {
      ...aiServiceOptions,
      // 切书后旧请求仍可能回报费用，记在发起时的书上。
      onUsage: createUsageHandler(() => source, () => binding === generation),
    })
  },
  backend: idbBackend,
  artifacts: defaultArtifactSync,
  now: () => Date.now(),
}

/** 最近一次 bind 的加载过程（重复 bind 早退时返回它，让调用方等同一次加载） */
let bindInflight: Promise<void> | null = null
/** 当前绑定书的身份：写信封要 bookKey / title / author / 章节数，bind 时记下 */
interface StudyMeta { bookKey: string; title: string; author?: string; fp: string; chapterCount: number; legacyFp?: string }
let bookMeta: StudyMeta | null = null
let generation = 0
let resetOutbox = () => {}

/** 仅测试用：清掉节流定时器、当前书身份与已读信封 */
export const resetStudySync = () => {
  resetOutbox()
  generation++
  bookMeta = null
}

/** 本机有没有值得同步上去的东西（速读 / 自测 / 答题任一） */
function hasStudyContent(data: StudyData): boolean {
  return !!data.kit || !!data.quiz || Object.keys(data.answers).length > 0
}

function mergeEnvelope(local: StudyData, env: ArtifactEnvelope<StudyData>, key: string, forUpload = false) {
  const sanitized = sanitizeStudyData(env.data)
  // 升级前写的信封用旧算法指纹：与当前总结的旧算法指纹相同就认作当前（见 migrateLegacyFp）
  const legacy = bookMeta?.fp === key ? bookMeta.legacyFp : undefined
  const inputsFp = legacy && env.inputsFp === legacy ? key : env.inputsFp
  const remote: StudyData = migrateLegacyFp({
    ...sanitized,
    ...(sanitized.kit && !sanitized.kitFp ? { kitFp: inputsFp || key } : {}),
    ...(sanitized.quiz && !sanitized.quizFp ? { quizFp: inputsFp || key } : {}),
    ...(env.updatedAt && !sanitized.updatedAt ? { updatedAt: env.updatedAt } : {}),
  }, legacy ?? '', key)
  return mergeStudyData(local, remote, { remoteStale: isInputsStale(inputsFp, key), newestParts: forUpload })
}

export interface BoundStudyState extends StudyState {
  /** 已确认本机及云端有无存档。未启用同步时仅需确认本机。 */
  fillReady: boolean
}

export function createStudySync(set: (patch: Partial<BoundStudyState>) => void, get: () => BoundStudyState, abortAll: () => void) {
  let boundTarget = ''
  const target = () => JSON.stringify([useConfigStore.getState().webdavConfig.enabled, artifactTarget()])
  const bindingId = () => generation
  const current = (binding: number) => binding === generation && boundTarget === target()
  /**
   * 只在书没换的前提下写回；本机先落盘（离线也要能用），云端交给节流。
   * `kitFp` / `quizFp` 只在刚生成对应那份时跟着 patch 进来，答题记录不带——答题不改变生成物的上游。
   */
  const commit = (key: string, patch: Partial<StudyData>) => {
    if (get().bookKey !== key) return false
    const now = studyDeps.now()
    const data: StudyData = {
      ...get().data, ...patch, updatedAt: now,
      ...(patch.kit ? { kitUpdatedAt: now } : {}),
      ...(patch.quiz ? { quizUpdatedAt: now } : {}),
    }
    set({ data, stale: isStudyStale(data, key), staleParts: stalePartsOf(data, key),
      sync: get().sync === 'newer' ? 'newer' : 'offline' })
    const meta = bookMeta
    const value = { meta, data }
    protectEdit({ kind: 'study', key, target: artifactTarget(), value },
      () => studyDeps.backend.save(key, { ...data, artifactBookKey: meta?.bookKey }),
      meta && meta.fp === key ? id => outbox.enqueue(JSON.stringify([meta.bookKey, key]), { meta, data }, id) : undefined)
    return true
  }

  const syncCtx = () => (bookMeta ? studyDeps.artifacts.ctx(bookMeta.bookKey) : null)

  const outbox = createArtifactOutbox<{ meta: StudyMeta; data: StudyData }>(
    'study', STUDY_SYNC_DEBOUNCE_MS, () => studyDeps.artifacts === defaultArtifactSync,
    async (_id, { meta, data }) => {
      const key = meta.fp
      const isCurrent = () => get().bookKey === key && bookMeta?.bookKey === meta.bookKey
      const status = (sync: StudySyncState) => { if (isCurrent()) set({ sync }) }
      const ctx = studyDeps.artifacts.ctx(meta.bookKey)
      if (!ctx) {
        status('offline')
        return false
      }
      for (let attempt = 0; attempt < 3; attempt++) {
        const known = await studyDeps.artifacts.load<StudyData>('study', ctx)
        if (known.status !== 'ok' && known.status !== 'missing') {
          status(known.status === 'newer' ? 'newer' : 'offline')
          return false
        }
        const local = isCurrent() ? get().data : data
        const merged = known.status === 'ok' ? mergeEnvelope(local, known.env, key, true) : null
        const value = merged?.data ?? local
        if (!merged || merged.changedRemote) {
          const env = buildEnvelope<StudyData>({
            kind: 'study', bookKey: meta.bookKey, title: meta.title, author: meta.author,
            inputsFp: studyEnvelopeFp(value, key), chapterCount: meta.chapterCount, data: value, now: studyDeps.now(),
          })
          const result = ctx.io.writeVersion
            ? await writeArtifact(env, ctx, known)
            : await studyDeps.artifacts.save(env, ctx, known) ? 'saved' : 'failed'
          if (result === 'conflict') continue
          if (result !== 'saved') {
            status('offline')
            return false
          }
        }
        if (merged?.changedLocal && isCurrent() && get().data === local) {
          set({ data: value, stale: isStudyStale(value, key), staleParts: stalePartsOf(value, key) })
          await studyDeps.backend.save(key, { ...value, artifactBookKey: meta.bookKey })
        } else if (merged?.changedLocal && known.status === 'ok' && !isCurrent()) {
          const latest = sanitizeStudyData(await studyDeps.backend.load(key))
          const combined = mergeEnvelope(latest, { ...known.env, data: value }, key, true)
          if (combined.changedLocal) await studyDeps.backend.save(key, { ...combined.data, artifactBookKey: meta.bookKey })
        }
        if (get().data === local || get().data === value) status('synced')
        return true
      }
      status('offline')
      return false
    },
  )
  resetOutbox = outbox.reset

  const scheduleSync = (key: string) => {
    if (!bookMeta || bookMeta.fp !== key) return
    outbox.enqueue(JSON.stringify([bookMeta.bookKey, key]), { meta: bookMeta, data: get().data })
  }

  /**
   * 读云端那份并对齐本机。本机数据先显示（bind 里已经 set 过），这里只做合并：
   * 合并结果与本机不同就刷新界面，与云端不同就排队写回。
   */
  const pullRemote = async (key: string, binding: number, localKnown: boolean) => {
    const ctx = syncCtx()
    if (!ctx) return set({ sync: 'offline', fillReady: localKnown && !useConfigStore.getState().webdavConfig.enabled })
    set({ sync: 'syncing' })
    const parsed = await studyDeps.artifacts.load<StudyData>('study', ctx)
    // 换书了：这次的结果作废（否则会把 A 书的速读包显示在 B 书上）
    if (binding !== generation) return
    if (!current(binding)) return set({ sync: 'offline' })
    const local = get().data
    if (parsed.status === 'missing') {
      // 云端还没有这份存档：本机内容（离线时生成的）推上去，换设备才看得到
      set({ sync: 'idle', fillReady: localKnown })
      if (hasStudyContent(local)) scheduleSync(key)
      return
    }
    if (parsed.status === 'error' || parsed.status === 'bad') return set({ sync: 'offline' })
    if (parsed.status === 'newer') return set({ sync: 'newer' })
    const merged = mergeEnvelope(local, parsed.env, key)
    if (merged.changedLocal) {
      set({ data: merged.data, stale: isStudyStale(merged.data, key), staleParts: stalePartsOf(merged.data, key) })
      void studyDeps.backend.save(key, { ...merged.data, artifactBookKey: ctx.bookKey }).catch((e) => logger.warn('[study] 保存失败', e))
    }
    set({ sync: merged.changedRemote ? 'offline' : 'synced', fillReady: localKnown })
    // 本机有云端没有的东西（比如新答的题）：排一次写回
    if (merged.changedRemote) scheduleSync(key)
  }

  const bind: StudyState['bind'] = async (book) => {
    const key = studyKeyOf(book)
    const nextMeta = {
      bookKey: bookKeyOf(book),
      title: book.title ?? '',
      author: book.author,
      fp: key,
      chapterCount: book.chapters.length,
      legacyFp: legacyStudyKeyOf(book),
    }
    const meta = bookMeta
    // 身份先记住：云端读写要靠它，同一本书重复 bind 也要保证它是最新的
    bookMeta = nextMeta
    // 指纹一样但书不一样（章节 id 与总结长度全撞上）时不能早退：那是两本书，信封都不同
    if (get().bookKey === key && meta?.bookKey === nextMeta.bookKey && boundTarget === target()) return bindInflight ?? undefined
    abortAll()
    const binding = ++generation
    boundTarget = target()
    outbox.schedule()
    // 先切换并清空，再异步加载：避免旧书数据短暂显示在新书上
    set({
      bookKey: key,
      artifactBookKey: nextMeta.bookKey,
      data: emptyStudyData(),
      chat: [],
      askDraft: null,
      running: { kit: false, quiz: false, ask: false },
      kitProgress: null,
      errors: { kit: null, quiz: null },
      sync: 'syncing',
      fillReady: false,
      stale: false,
      staleParts: { kit: false, quiz: false },
    })
    // 记下这次加载：同一本书再次 bind（StrictMode / 组件重挂载）会直接早退，
    // 但调用方的 `.then(autoGenerate)` 必须等到本机数据读完——否则它看到的是空数据，会重复生成并清掉答题记录
    const storageTarget = artifactTarget()
    const run = (async () => {
      let localKnown = true
      const read = async (fp: string) => {
        try {
          const data = await studyDeps.backend.load(fp)
          return data?.artifactBookKey && data.artifactBookKey !== nextMeta.bookKey ? null : data
        } catch {
          localKnown = false
          return null
        }
      }
      let loaded = await read(key)
      // 升级迁移：本机数据还存在旧算法键下（指纹算法改成按内容），读出来换到新键，旧键不删
      let migrated = false
      if (!loaded && nextMeta.legacyFp !== key) {
        const old = await read(nextMeta.legacyFp)
        if (old) {
          loaded = migrateLegacyFp(sanitizeStudyData(old), nextMeta.legacyFp, key)
          migrated = true
        }
      }
      if (studyDeps.artifacts === defaultArtifactSync) {
        loaded = await readPendingStudy(nextMeta.bookKey, key, loaded, storageTarget)
      }
      if (binding !== generation) return
      if (!current(binding)) return set({ sync: 'offline' })
      const local: StudyData = loaded ? { ...sanitizeStudyData(loaded) } : emptyStudyData()
      if (migrated) void studyDeps.backend.save(key, { ...local, artifactBookKey: nextMeta.bookKey }).catch((e) => logger.warn('[study] 迁移保存失败', e))
      if (loaded) {
        // 本机这份就是按当前指纹存的：哪一份没写指纹（旧数据）就给哪一份补当前指纹，别把它误判成「按旧总结生成」
        if (local.kit && !local.kitFp) local.kitFp = key
        if (local.quiz && !local.quizFp) local.quizFp = key
        set({ data: local, stale: isStudyStale(local, key), staleParts: stalePartsOf(local, key) })
      }
      // 本机数据已经能用了，云端那份只是可能更全 / 更新：异步对齐，不阻塞界面
      await pullRemote(key, binding, localKnown)
    })().catch(() => {
      if (binding === generation) set({ sync: 'offline', fillReady: false })
    })
    bindInflight = run
    await run
  }

  return { bind, commit, syncCtx, bindingId, current }
}
