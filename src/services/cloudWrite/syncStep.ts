import type { BookSummary } from '@/types/book'
import type { BookStep } from '../regeneration/fingerprint'
import type { WritebackIO } from './io'
import { writeStepBack } from '../regeneration/cloudWriteback'
import i18n from '@/i18n'
import { sourceDigest } from '../source/identity'

export async function syncStep(io: WritebackIO, summary: BookSummary, fileName: string, step: BookStep, clearPartial = false, file?: File | null) {
  const value = step === 'overall' ? summary.overallSummary : summary[step]
  const source = file ? await sourceDigest(file) : undefined
  const result = await writeStepBack({ fileName, source, step, value, model: summary.stepModels?.[step], fp: summary.stepsFp![step]!, clearPartial }, io)
  if (result.status === 'saved' && result.sidecar === 'saved') return null
  return i18n.t(result.status === 'saved' ? 'cloudWrite.pending' : 'cloudWrite.local')
}
