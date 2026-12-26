import { type PipelinePhase, type PipelineWarning } from '@/services/pipeline/bookPipeline'

export const PHASE_STEP_KEY: Record<Exclude<PipelinePhase, 'chapters'>, string> = {
  connections: 'progress.analyzingConnections',
  overall: 'progress.generatingOverallSummary',
  charts: 'progress.generatingKeyCharts',
  combined: 'progress.generatingCombinedMindMap',
}

export const WARNING_KEY: Partial<Record<PipelineWarning, string>> = {
  connections: 'progress.postPhaseConnectionsFailed',
  overall: 'progress.postPhaseOverallFailed',
  charts: 'progress.postPhaseChartsFailed',
  combined: 'progress.postPhaseCombinedFailed',
}
