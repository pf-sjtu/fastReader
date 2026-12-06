/** 提取预检界面用到的两个小 hook（与组件分文件：fast refresh 要求组件文件只导出组件） */
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { PreflightTranslate } from '@/services/preflight/describe'
import type { PreflightState } from '@/hooks/useBookFile'
import type { ChapterData } from '@/services/epubProcessor'
import { estimateRun, type RunEstimate } from '@/services/runEstimate'

/** i18n 翻译器适配：缺键时回退到规则里的中文默认文案 */
export function usePreflightTranslate(): PreflightTranslate {
  const { t } = useTranslation()
  return useMemo(() => (key, defaultValue, vars) => t(key, { defaultValue, ...vars }), [t])
}

/** 预检默认排除、且用户没再勾回的章：单独估一份，显示预检省下了多少 */
export function usePreflightExcluded(
  preflight: PreflightState | null | undefined,
  chapters: readonly ChapterData[],
  selected: ReadonlySet<string>,
  model: string | undefined
): RunEstimate | null {
  return useMemo(() => {
    const ids = new Set(preflight?.report?.excludedIds)
    const dropped = chapters.filter((c) => ids.has(c.id) && !selected.has(c.id))
    return dropped.length > 0 ? estimateRun(dropped.map((c) => c.content ?? ''), model) : null
  }, [preflight, chapters, selected, model])
}
