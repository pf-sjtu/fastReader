import { create } from 'zustand'

export type SectionName = 'ai' | 'processing' | 'webdav' | 'prompts' | 'history' | 'batch' | 'usage' | 'modelQuirks' | 'collections'
export type SyncStatus = 'idle' | 'loading' | 'syncing' | 'conflict' | 'offline' | 'error'

export interface SyncState {
  status: SyncStatus
  initialized: boolean
  writable: boolean
  lastSyncedAt: string | null
  conflicts: string[]
  error: string | null
  writeErrors: Partial<Record<SectionName, string>>
  setStatus: (status: SyncStatus, patch?: Partial<Omit<SyncState, 'setStatus'>>) => void
}

export const useSyncStatusStore = create<SyncState>()((set) => ({
  status: 'idle',
  initialized: true,
  writable: true,
  lastSyncedAt: null,
  conflicts: [],
  error: null,
  writeErrors: {},
  setStatus: (status, patch) => set({ status, ...(patch ?? {}) }),
}))

export function stateWriteIssue(code?: string) {
  if (code === 'storage_readonly') return 'sync.storageReadonly'
  if (code === 'state_row_too_large' || code === 'payload_too_large') return 'sync.storageFull'
  return undefined
}

export function setWriteError(section: SectionName, code?: string) {
  useSyncStatusStore.setState(({ writeErrors }) => ({
    ...(code === 'storage_readonly' ? { writable: false } : {}),
    writeErrors: { ...writeErrors, [section]: code },
  }))
}
