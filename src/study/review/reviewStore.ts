import { create } from 'zustand'
import { createStore, get as idbGet, update } from 'idb-keyval'
import { artifactTarget, buildEnvelope, loadArtifactResult, syncContextFor, writeArtifact, type ArtifactLoad, type SyncContext } from '@/services/artifacts'
import { createArtifactOutbox } from '@/services/artifacts/outbox'
import { protectEdit } from '@/services/localData/status'
import { readPendingReview } from '@/services/localData/pending'
import { syncLibraryReviewSummary } from '@/services/library/libraryStore'
import type { ReviewSummary } from '@/services/library/types'
import { splitBookKey } from '@/notes/notesStore'
import { logger } from '@/lib/logger'
import type { ReviewSources } from './cards'
import { readReviewData, type ReviewCard, type ReviewData } from './data'
import { changeReviewCard, mergeReviewCards, reviewCardsEqual } from './merge'
import { reconcileReviewCards } from './reconcile'
import { dueReviewCards, limitMergedNewCards, localDay, scheduleReview, type ReviewRating } from './schedule'
import { summarizeReview } from './summary'

export const REVIEW_SYNC_DEBOUNCE_MS = 3000
type SyncStatus = 'idle' | 'pending' | 'synced' | 'offline' | 'newer'

interface ReviewState {
  scope?: string
  bookKey: string | null
  /** null 表示未开启；空数组仍是已开启的复习记录。 */
  cards: ReviewCard[] | null
  loading: boolean
  sync: SyncStatus
  bind: (bookKey: string | null) => Promise<void>
  enable: (sources: ReviewSources) => void
  reconcile: (sources: ReviewSources) => void
  rate: (id: string, rating: ReviewRating) => boolean
  removeStale: (id: string) => boolean
}

interface ReviewDependencies {
  now(): number
  load(key: string): Promise<unknown>
  save(key: string, data: ReviewData): Promise<void>
  context(key: string): SyncContext | null
  saveSummary(key: string, summary: ReviewSummary, expectedTarget?: string): Promise<void>
  target?(): string
}

export const scopedStorageKey = (scope: string | undefined, key: string) => (scope ? `${scope}::${key}` : key)

let db: ReturnType<typeof createStore> | undefined
const idb = () => (db ??= createStore('juhua-review', 'books'))
const production: ReviewDependencies = {
  now: Date.now,
  load: async (key) => typeof indexedDB === 'undefined' ? undefined : idbGet(key, idb()),
  save: (key, data) => update<ReviewData>(key, (previous) => ({
    cards: mergeReviewCards(data.cards, readReviewData(previous)?.cards ?? [], Date.now()),
  }), idb()),
  context: syncContextFor,
  saveSummary: syncLibraryReviewSummary,
  target: artifactTarget,
}

async function loadReview(ctx: SyncContext): Promise<ArtifactLoad<ReviewData>> {
  const result = await loadArtifactResult('review', ctx)
  if (result.status !== 'ok') return result
  const data = readReviewData(result.env.data)
  return data ? { ...result, env: { ...result.env, data } } : { status: 'bad', reason: 'bad-review-data' }
}

export function createReviewStore(deps: ReviewDependencies = production) {
  return create<ReviewState>()((set, get) => {
    let binding = 0
    let boundScope: string | undefined
    const isBound = (key: string, scope?: string) => get().bookKey === key && boundScope === scope
    const status = (key: string, sync: SyncStatus, scope?: string) => { if (isBound(key, scope)) set({ sync }) }
    const today = () => localDay(new Date(deps.now()))
    const merge = (local: ReviewCard[], remote: ReviewCard[], now: number) =>
      limitMergedNewCards(mergeReviewCards(local, remote, now), now)
    const readLocal = async (scope: string | undefined, key: string) => {
      try {
        return readReviewData(await deps.load(scopedStorageKey(scope, key)))
      } catch (error) {
        logger.warn('[review] 本机读取失败', error)
        return null
      }
    }
    const persist = async (scope: string | undefined, key: string, cards: ReviewCard[]) => {
      try {
        await deps.save(scopedStorageKey(scope, key), { cards })
      } catch (error) {
        logger.warn('[review] 本机保存失败', error)
      }
    }

    const outbox = createArtifactOutbox<ReviewCard[]>('review', REVIEW_SYNC_DEBOUNCE_MS, () => deps === production,
      async (key, queued) => {
        const target = deps.target?.()
        const ctx = deps.context(key)
        if (!ctx) {
          status(key, 'offline', target)
          return false
        }
        const inScope = () => deps.target?.() === target
        for (let attempt = 0; attempt < 3; attempt++) {
          const known = await loadReview(ctx)
          if (!inScope()) return false
          if (known.status !== 'ok' && known.status !== 'missing') {
            status(key, known.status === 'newer' ? 'newer' : 'offline', target)
            return false
          }
          const now = deps.now()
          const stored = (await readLocal(target, key))?.cards ?? []
          const current = isBound(key, target) ? get().cards ?? [] : []
          const local = mergeReviewCards(current, mergeReviewCards(stored, queued, now), now)
          const remote = known.status === 'ok' ? known.env.data.cards : []
          const cards = merge(local, remote, now)
          let savedAt = known.status === 'ok' ? known.env.updatedAt : 0
          if (known.status === 'missing' || !reviewCardsEqual(cards, remote)) {
            const env = buildEnvelope<ReviewData>({
              kind: 'review', bookKey: key, ...splitBookKey(key), inputsFp: '', data: { cards },
              now: Math.max(now, savedAt + 1), createdAt: known.status === 'ok' ? known.env.createdAt : undefined,
            })
            if (!inScope()) return false
            const result = await writeArtifact(env, ctx, known)
            if (result === 'conflict') continue
            if (result !== 'saved') {
              status(key, 'offline', target)
              return false
            }
            savedAt = env.updatedAt
          }
          if (!inScope()) return false
          if (isBound(key, target)) {
            const latest = get().cards ?? []
            const combined = merge(latest, cards, deps.now())
            if (!reviewCardsEqual(latest, combined)) set({ cards: combined })
            status(key, reviewCardsEqual(combined, cards) ? 'synced' : 'pending', target)
            await persist(target, key, combined)
          } else {
            const latest = (await readLocal(target, key))?.cards ?? []
            await persist(target, key, merge(latest, cards, deps.now()))
          }
          if (!inScope()) return false
          const nextSummary = summarizeReview(cards, today(), savedAt)
          await (target !== undefined ? deps.saveSummary(key, nextSummary, target) : deps.saveSummary(key, nextSummary))
          return true
        }
        status(key, 'offline', target)
        return false
      })

    const commit = (cards: ReviewCard[]) => {
      const { bookKey, sync } = get()
      if (!bookKey) return
      const scope = boundScope
      set({ cards, sync: sync === 'newer' ? sync : 'pending' })
      protectEdit({ kind: 'review', key: bookKey, target: scope ?? '', value: cards },
        () => deps.save(scopedStorageKey(scope, bookKey), { cards }),
        deps.target?.() === scope ? id => outbox.enqueue(bookKey, cards, id) : undefined)
    }

    const editDue = (id: string, edit: (card: ReviewCard, now: number) => ReviewCard, filter: (card: ReviewCard) => boolean) => {
      const cards = get().cards
      const day = today()
      const due = cards ? dueReviewCards(cards, day) : []
      const card = due.find((item) => item.id === id)
      if (!cards || !card || !filter(card)) return false
      const changed = edit(card, deps.now())
      commit(cards.map((item) => item === card ? changed : item))
      return true
    }

    return {
      bookKey: null,
      cards: null,
      loading: false,
      sync: 'idle',
      bind: async (bookKey) => {
        const target = deps.target?.()
        if (get().bookKey === bookKey && boundScope === target) return
        const token = ++binding
        boundScope = target
        set({ bookKey, scope: target, cards: null, loading: !!bookKey, sync: 'idle' })
        if (!bookKey) return
        outbox.schedule()
        const saved = await readLocal(target, bookKey)
        const previous = saved?.cards ?? null
        const localCards = deps === production && target !== undefined
          ? await readPendingReview(bookKey, previous, target) : previous
        if (token !== binding) return
        if (target !== deps.target?.()) return set({ loading: false, sync: 'offline' })
        if (localCards) set({ cards: merge(localCards, [], deps.now()) })
        const ctx = deps.context(bookKey)
        if (!ctx) {
          set({ loading: false, sync: 'offline' })
          return
        }
        const known = await loadReview(ctx)
        if (token !== binding) return
        if (deps.target?.() !== target) {
          set({ loading: false, sync: 'offline' })
          return
        }
        const local = get().cards
        if (known.status !== 'ok') {
          if (known.status === 'missing' && local) outbox.enqueue(bookKey, local)
          set({
            loading: false,
            sync: known.status === 'newer' ? 'newer' : known.status === 'missing' ? local ? 'pending' : 'idle' : 'offline',
          })
          return
        }
        const remote = known.env.data.cards
        const cards = merge(local ?? [], remote, deps.now())
        const pending = !reviewCardsEqual(cards, remote)
        set({ cards, loading: false, sync: pending ? 'pending' : 'synced' })
        if (!local || !reviewCardsEqual(local, cards)) void persist(target, bookKey, cards)
        if (pending) outbox.enqueue(bookKey, cards)
      },
      enable: (sources) => {
        if (get().loading || get().cards) return
        commit(reconcileReviewCards([], sources, today(), deps.now()))
      },
      reconcile: (sources) => {
        const { cards, loading } = get()
        if (!cards || loading) return
        const next = reconcileReviewCards(cards, sources, today(), deps.now())
        if (next !== cards) commit(next)
      },
      rate: (id, rating) => editDue(
        id, (card, now) => changeReviewCard(card, scheduleReview(card, rating, localDay(new Date(now))), now), () => true,
      ),
      removeStale: (id) => editDue(id, (card, now) => changeReviewCard(card, { deleted: true }, now), (card) => card.sourceStale),
    }
  })
}

export const useReviewStore = createReviewStore()
