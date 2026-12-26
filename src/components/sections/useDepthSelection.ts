import { useMemo, useState } from 'react'
import type { ChapterData } from '@/services/epubProcessor'
import { freezeDepths, type DepthPlan } from '@/services/extractionDepth'

const empty: DepthPlan = Object.freeze({})

export function useDepthSelection(chapters: ChapterData[], selected: Set<string>, file?: File | null) {
  const [draft, edit] = useState<{ target: ChapterData[]; file?: File | null; plan: DepthPlan }>()
  const plan = draft && draft.target === chapters && draft.file === file ? draft.plan : empty
  const depths = useMemo(() => freezeDepths(Object.fromEntries(Object.entries(plan)
    .filter(([id]) => selected.has(id)))), [plan, selected])
  return { plan, depths, onChange: (next: DepthPlan) => edit({ target: chapters, file, plan: next }) }
}
