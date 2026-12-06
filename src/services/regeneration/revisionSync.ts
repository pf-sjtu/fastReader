/**
 * `revisions` 信封的拉取与写回：复用产物信封的全部规则（`services/artifacts`）。
 *
 * - 云端版本更高 / 读不懂 / 这一轮没读成：一律不写（`writeArtifact` 的守卫），本机照常用；
 * - 写回带 ETag（`If-Match`）或「必须不存在」，冲突（412）时重读、重合并，最多 3 次。
 */
import {
  buildEnvelope,
  loadArtifactResult,
  writeArtifact,
  type ArtifactLoad,
  type SyncContext,
} from '@/services/artifacts'
import { logger } from '@/lib/logger'
import { mergeRevisionBooks, revisionDeps, sanitizeRevisionBook, type RevisionBook } from './revisionStore'

/**
 * 本机落盘 + 推送（取消钉选等不经模型的改动用）：先存本机，再与云端合并写回，合并结果也存回本机。
 * 返回合并后的记录（推送失败时就是本机那份）。
 */
export async function saveAndPushRevisions(
  bookKey: string,
  book: RevisionBook,
  meta: { title: string; author?: string },
  ctx: SyncContext | null
): Promise<RevisionBook> {
  await revisionDeps.backend.save(bookKey, book)
  if (!ctx) return book
  const pushed = await pushRevisions(ctx, book, meta)
  if (pushed.book !== book) await revisionDeps.backend.save(bookKey, pushed.book)
  return pushed.book
}

export type RevisionPull =
  | { status: 'ok'; book: RevisionBook; changedLocal: boolean; changedRemote: boolean }
  /** 云端没有：本机有内容就该推上去 */
  | { status: 'missing' }
  /** 版本更高 / 读不懂 / 读失败：只读不写 */
  | { status: 'hold'; reason: 'newer' | 'bad' | 'error' }

export async function pullRevisions(ctx: SyncContext | null, local: RevisionBook): Promise<RevisionPull> {
  if (!ctx) return { status: 'hold', reason: 'error' }
  const r = await loadArtifactResult<RevisionBook>('revisions', ctx)
  if (r.status === 'missing') return { status: 'missing' }
  if (r.status !== 'ok') return { status: 'hold', reason: r.status }
  return { status: 'ok', ...mergeRevisionBooks(local, sanitizeRevisionBook(r.env.data)) }
}

export type RevisionPush = 'saved' | 'held' | 'failed'

/**
 * 合并后写回。返回合并后的记录（本机应据此落盘）与写回结果。
 * meta：信封要的书身份（title / author），`inputsFp` 恒为空串（没有上游，不判过时）。
 */
export async function pushRevisions(
  ctx: SyncContext | null,
  local: RevisionBook,
  meta: { title: string; author?: string },
  now: () => number = Date.now
): Promise<{ result: RevisionPush; book: RevisionBook }> {
  if (!ctx) return { result: 'failed', book: local }
  let book = local
  for (let attempt = 0; attempt < 3; attempt++) {
    const known: ArtifactLoad<RevisionBook> = await loadArtifactResult<RevisionBook>('revisions', ctx)
    if (known.status === 'newer' || known.status === 'bad' || known.status === 'error') {
      logger.warn('[revisions] 云端信封不可写，只保存在本机', known.status)
      return { result: 'held', book }
    }
    let createdAt: number | undefined
    if (known.status === 'ok') {
      const merged = mergeRevisionBooks(book, sanitizeRevisionBook(known.env.data))
      book = merged.book
      createdAt = known.env.createdAt
      if (!merged.changedRemote) return { result: 'saved', book }
    }
    const env = buildEnvelope<RevisionBook>({
      kind: 'revisions',
      bookKey: ctx.bookKey,
      title: meta.title,
      author: meta.author,
      inputsFp: '',
      data: book,
      now: now(),
      createdAt,
    })
    const w = await writeArtifact(env, ctx, known)
    if (w === 'saved') return { result: 'saved', book }
    if (w !== 'conflict') return { result: 'failed', book }
  }
  return { result: 'failed', book }
}
