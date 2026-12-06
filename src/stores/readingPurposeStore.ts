/**
 * 阅读目的（会话级 UI 状态，不持久化、不上云）：
 * - purpose：选章页正在选的目的（默认「不指定」，不让上次的选择悄悄影响下一本书的费用）
 * - activePurpose：当前结果实际按哪个目的处理——处理开始时由 useProcessingRun 写入，
 *   元数据与结果页标题栏读它
 */
import { create } from 'zustand'
import type { ReadingPurpose } from '@/services/prompts/readingPurpose'

interface ReadingPurposeState {
  purpose: ReadingPurpose
  activePurpose: ReadingPurpose
  setPurpose: (p: ReadingPurpose) => void
  setActivePurpose: (p: ReadingPurpose) => void
}

export const useReadingPurposeStore = create<ReadingPurposeState>((set) => ({
  purpose: 'none',
  activePurpose: 'none',
  setPurpose: (purpose) => set({ purpose }),
  setActivePurpose: (activePurpose) => set({ activePurpose }),
}))
