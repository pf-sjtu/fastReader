import { createStore, get, update } from 'idb-keyval'
import { logger } from '@/lib/logger'
import { artifactTarget } from './io'
import { acknowledge } from '../localData/status'
import { protectedWrite } from '../localData/storage'
import { DAV_CAPABILITY_EVENT } from '../webdav/capabilities'

export interface Entry<T> {
  id: string
  key: string
  value: T
}

/** 失败的任务保留在本机。只确认发送过的版本，避免同时编辑时误删新任务。 */
export function createArtifactOutbox<T>(
  kind: string,
  delay: number,
  isProduction: () => boolean,
  send: (key: string, value: T) => Promise<boolean>,
) {
  let store: ReturnType<typeof createStore> | undefined
  const idb = () => (store ??= createStore('juhua-artifact-outbox', 'pending'))
  const memory = new Map<string, Record<string, Entry<T>>>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let flushing = false
  let rerun = false
  let writer: string | undefined
  const target = () => isProduction() ? JSON.stringify([kind, artifactTarget()]) : kind
  const change = (scope: string, edit: (current: Record<string, Entry<T>>) => Record<string, Entry<T>>, valid = () => true) => {
    memory.set(scope, edit(memory.get(scope) ?? {}))
    if (scope !== kind && typeof indexedDB !== 'undefined') {
      return protectedWrite(() => update<Record<string, Entry<T>>>(scope, (current) => valid() ? edit(current ?? {}) : current ?? {}, idb()))
        .then(() => true, (error) => {
          logger.warn('[artifacts] 待同步队列保存失败', error)
          return false
        })
    }
    return Promise.resolve(false)
  }

  const flush = async () => {
    if (flushing) {
      rerun = true
      return
    }
    flushing = true
    const scope = target()
    try {
      const disk = scope === kind || typeof indexedDB === 'undefined'
        ? {}
        : await get<Record<string, Entry<T>>>(scope, idb()).catch(() => null)
      const pending = { ...disk, ...memory.get(scope) }
      for (const [key, entry] of Object.entries(pending)) {
        if (scope !== target()) break
        try {
          if (!await send(entry.key, entry.value)) continue
          acknowledge(entry.id)
          await change(scope, (current) => {
            if (current[key]?.id !== entry.id) return current
            const next = { ...current }
            delete next[key]
            return next
          })
        } catch (error) {
          logger.warn('[artifacts] 待同步任务失败', kind, error)
        }
      }
    } finally {
      flushing = false
      if (rerun) {
        rerun = false
        schedule()
      }
    }
  }

  function schedule() {
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      void flush().catch((error) => logger.warn('[artifacts] 待同步队列读取失败', error))
    }, delay)
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('online', schedule)
    window.addEventListener(DAV_CAPABILITY_EVENT, schedule)
  }
  return {
    enqueue(key: string, value: T, id: string = crypto.randomUUID()) {
      const scope = target()
      writer ??= crypto.randomUUID()
      const slot = JSON.stringify([key, writer])
      const entry = { id, key, value }
      const saved = change(scope, (current) => ({ ...current, [slot]: entry }), () => memory.get(scope)?.[slot]?.id === id)
      schedule()
      return saved
    },
    schedule,
    reset() {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      memory.clear()
    },
  }
}
