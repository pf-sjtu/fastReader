import { create } from 'zustand'
import { protectedWrite, requestPersistence } from './storage'

export type PersonalKind = 'notes' | 'review' | 'study' | 'collections'
export interface PendingEdit {
  kind: PersonalKind
  key: string
  target: string
  value: unknown
  id: string
  failed: boolean
}

export const useLocalDataStatus = create<{
  edits: Map<string, PendingEdit>
  paid: Set<string>
}>(() => ({ edits: new Map(), paid: new Set() }))

export function cacheResult(key: string, ok: boolean) {
  if (ok) requestPersistence()
  const { paid } = useLocalDataStatus.getState()
  if (paid.has(key) === !ok) return
  const next = new Set(paid)
  if (ok) next.delete(key)
  else next.add(key)
  useLocalDataStatus.setState({ paid: next })
}

export async function paidWrite(key: string, write: () => Promise<void>) {
  try {
    await protectedWrite(write)
    cacheResult(key, true)
  } catch (error) {
    cacheResult(key, false)
    throw error
  }
}

// 主库、队列、云端共享同一个版本号。后到的旧回执不能改变新版本的状态。
const slotOf = (edit: Pick<PendingEdit, 'kind' | 'key' | 'target'>) => JSON.stringify([edit.kind, edit.key, edit.target])
// 队列先成功也要完成主库配额重试。只有同一条目的新写入能取消旧重试。
const saving = new Map<string, string>()
export function acknowledge(id: string) {
  const { edits } = useLocalDataStatus.getState()
  for (const [slot, edit] of edits) {
    if (edit.id !== id) continue
    const next = new Map(edits)
    next.delete(slot)
    useLocalDataStatus.setState({ edits: next })
    return
  }
}

export function protectEdit(
  input: Omit<PendingEdit, 'id' | 'failed'>,
  save: () => Promise<void>,
  enqueue?: (id: string) => Promise<boolean>,
) {
  const id = crypto.randomUUID()
  const slot = slotOf(input)
  const current = () => useLocalDataStatus.getState().edits
  const record = (failed: boolean) => useLocalDataStatus.setState({
    edits: new Map(current()).set(slot, { ...input, id, failed }),
  })
  record(false)
  saving.set(slot, id)
  const saved = protectedWrite(() => saving.get(slot) === id ? save() : Promise.resolve())
    .then(() => true, () => false)
    .finally(() => { if (saving.get(slot) === id) saving.delete(slot) })
  const queued = enqueue?.(id) ?? Promise.resolve(false)
  const check = (ok: boolean) => { if (ok) acknowledge(id) }
  void saved.then(check)
  void queued.then(check)
  void Promise.all([saved, queued]).then(() => {
    if (current().get(slot)?.id === id) record(true)
  })
  return id
}
