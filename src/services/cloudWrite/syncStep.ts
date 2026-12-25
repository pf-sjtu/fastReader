import type { BookSummary } from '@/types/book'
import type { BookStep } from '../regeneration/fingerprint'
import type { WritebackIO } from './io'
import { writeStepBack } from '../regeneration/cloudWriteback'
import i18n from '@/i18n'

export async function syncStep(io: WritebackIO, summary: BookSummary, fileName: string, step: BookStep, clearPartial = false) {
  const value = step === 'overall' ? summary.overallSummary : summary[step]
  const result = await writeStepBack({ fileName, step, value, fp: summary.stepsFp![step]!, clearPartial }, io)
  if (result.status === 'saved' && result.sidecar === 'saved') return null
  return i18n.t(result.status === 'saved' ? 'cloudWrite.pending' : 'cloudWrite.local')
}
