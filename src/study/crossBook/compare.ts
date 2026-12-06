import { z } from 'zod'
import { GENUI_LIMITS } from '@/components/markdown/genui/schema'
import format from '@/services/prompts/config/cross-book-compare.schema.json'
import { citationKey, mapCitation, type StudyCitation, type StudySourceBook } from './citations'

const claimLimits = format.schema.$defs.claim.properties
const claim = z.strictObject({
  text: z.string().trim().min(claimLimits.text.minLength).max(claimLimits.text.maxLength),
  cites: z.array(z.string()).max(claimLimits.cites.maxItems),
}).nullable()
const compareSchema = z.strictObject({
  rows: z.array(z.strictObject({
    label: z.string().trim().min(1).max(GENUI_LIMITS.label),
    cells: z.array(claim).min(2).max(GENUI_LIMITS.columns),
  })).min(1).max(GENUI_LIMITS.items),
  overview: z.strictObject({ consensus: claim, disagreement: claim, unique: claim }),
})

export type CheckedClaim = { status: 'absent' | 'unsupported' } | { status: 'supported'; text: string; cites: StudyCitation[] }

function checkClaim(value: z.infer<typeof claim>, sources: readonly StudySourceBook[], book?: StudySourceBook): CheckedClaim {
  if (!value) return { status: 'absent' }
  const cites = new Map<string, StudyCitation>()
  for (const raw of value.cites) {
    const cite = mapCitation(raw, sources)
    if (cite && (!book || (book.matched && cite.bookId === book.id))) cites.set(citationKey(cite), cite)
  }
  return cites.size ? { status: 'supported', text: value.text, cites: [...cites.values()] } : { status: 'unsupported' }
}

export function parseCompare(response: string, sources: readonly StudySourceBook[]) {
  let data: unknown
  try {
    const trimmed = response.trim()
    const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/iu.exec(trimmed)
    data = JSON.parse(fenced?.[1] ?? trimmed)
  } catch {
    return null
  }
  const parsed = compareSchema.safeParse(data)
  if (!parsed.success || parsed.data.rows.some((row) => row.cells.length !== sources.length)) return null
  const rows = parsed.data.rows.map((row) => ({ label: row.label,
    cells: row.cells.map((cell, i) => checkClaim(cell, sources, sources[i])) }))
  const unsupported = rows.reduce((count, row) => count + row.cells.filter((cell) => cell.status === 'unsupported').length, 0)
  const { consensus, disagreement, unique } = parsed.data.overview
  const matched = sources.filter((source) => source.matched)
  return { rows, unsupported, overview: {
    consensus: checkClaim(consensus, matched), disagreement: checkClaim(disagreement, matched), unique: checkClaim(unique, matched),
  } }
}
