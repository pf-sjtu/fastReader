// 处理历史：走共享分区 `history` 的 append 接口（服务端合并，多人同时写不丢）
import { create } from 'zustand'
import { appendToSection, registerSection, useSyncStatusStore } from '../../services/shared/sharedState'

export const HISTORY_SECTION = 'history' as const
export const MAX_RECORDS = 200

export interface ProcessingHistoryRecord {
  bookTitle: string
  fileName: string
  completedAt: string
  processingMode: 'summary' | 'mindmap' | 'combined-mindmap'
  model: string
  chapterCount: number
}

export interface HistorySnapshot {
  records: ProcessingHistoryRecord[]
}

export interface ProcessingHistoryState {
  records: ProcessingHistoryRecord[]
  addRecord: (record: Omit<ProcessingHistoryRecord, 'completedAt'>) => void
  /** 本地清空视图（共享历史不清空，避免影响他人） */
  clearLocalView: () => void
  replaceHistory: (data: HistorySnapshot) => void
}

const pending = new Map<string, ProcessingHistoryRecord>()
let flushing = false

function historyView(confirmed: ProcessingHistoryRecord[]): ProcessingHistoryRecord[] {
  return [...Array.from(pending.values()).reverse(), ...confirmed.filter((record) => !pending.has(record.fileName))]
    .slice(0, MAX_RECORDS)
}

async function flushHistory(): Promise<void> {
  if (flushing || !pending.size) return
  flushing = true
  try {
    while (pending.size) {
      const records = Array.from(pending.values()).reverse()
      const saved = await appendToSection<HistorySnapshot>(HISTORY_SECTION, { records })
      if (!saved) return
      for (const record of records) {
        if (pending.get(record.fileName) === record) pending.delete(record.fileName)
      }
      useProcessingHistoryStore.getState().replaceHistory(saved)
    }
  } finally {
    flushing = false
  }
}

export const useProcessingHistoryStore = create<ProcessingHistoryState>()((set, get) => ({
  records: [],

  addRecord: (record) => {
    const newRecord: ProcessingHistoryRecord = { ...record, completedAt: new Date().toISOString() }
    pending.delete(record.fileName)
    pending.set(record.fileName, newRecord)
    if (pending.size > MAX_RECORDS) pending.delete(pending.keys().next().value!)
    set({ records: historyView(get().records) })
    void flushHistory().catch(() => undefined)
  },

  clearLocalView: () => set({ records: [] }),

  replaceHistory: (data) =>
    set({ records: historyView(Array.isArray(data?.records) ? data.records : []) }),
}))

useSyncStatusStore.subscribe((state, previous) => {
  if (state.writable && !previous.writable) void flushHistory().catch(() => undefined)
})

registerSection<HistorySnapshot>(
  HISTORY_SECTION,
  {
    getData: () => ({ records: useProcessingHistoryStore.getState().records }),
    setData: (data) => useProcessingHistoryStore.getState().replaceHistory(data),
    debounceMs: 0,
  },
  { autoWrite: false }
)

// 便捷选择器
export const useProcessingHistory = () => useProcessingHistoryStore((state) => state.records)
