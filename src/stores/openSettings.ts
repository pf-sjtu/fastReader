import { create } from 'zustand'

export type ConfigTab = 'ai-providers' | 'processing' | 'prompts' | 'webdav' | 'fonts' | 'export-import'

export interface SettingsRequest {
  tab: ConfigTab
  trigger: HTMLElement | null
}

export const useSettingsStore = create<{ request: SettingsRequest | null }>(() => ({ request: null }))

/** 菜单项会随菜单卸载，调用方可传入持久的菜单触发按钮。 */
export function openSettings(tab: ConfigTab, trigger = document.activeElement as HTMLElement | null) {
  useSettingsStore.setState({ request: { tab, trigger } })
}
