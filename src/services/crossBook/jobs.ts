import { ARTIFACT_DIR } from '@/services/artifacts/envelope'
import { cloudCacheService } from '@/services/cloudCacheService'
import { webdavService } from '@/services/webdavService'
import { useConfigStore } from '@/stores/configStore'
import { useWebDAVStore } from '@/stores/webdav'
import { buildIndex, IndexBuildControl, type BuildProgress } from './build'
import { currentIndexScope } from './updateLocal'

interface Job {
  control: IndexBuildControl
  progress: BuildProgress
  paused: boolean
  cancelling: boolean
}

interface JobState {
  job?: Job
  error?: string
}
const idle: JobState = {}
const states = new Map<string, JobState>()
const listeners = new Set<() => void>()
export function subscribeBuild(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export const indexBuildState = (scope: string) => states.get(scope) ?? idle
function publish(scope: string, state: JobState) {
  states.set(scope, state)
  for (const listener of listeners) listener()
}

export function startIndexBuild(scope: string) {
  const current = currentIndexScope()
  if (!current || current.scopeKey !== scope || indexBuildState(scope).job) return
  const currentScope = () => currentIndexScope()?.scopeKey === scope
  const control = new IndexBuildControl(currentScope)
  const update = (progress: BuildProgress) => publish(scope, {
    job: { control, progress, paused: indexBuildState(scope).job?.paused ?? false, cancelling: control.signal.aborted },
  })
  update({ done: 0, total: null })
  const unsubscribe = useWebDAVStore.subscribe(() => { if (!currentScope()) control.cancel() })
  void (async () => {
    if (!webdavService.isInitialized()) {
      const init = await webdavService.initialize(useConfigStore.getState().webdavConfig, { readOnly: true })
      control.check()
      if (!init.success) throw new Error(init.error)
    }
    const notesRoot = current.syncPath.replace(/\/+$/, '') + '/' + ARTIFACT_DIR
    await buildIndex(scope, notesRoot, {
      summaries: () => cloudCacheService.listSummaryFiles(current.syncPath),
      list: (path, deep) => webdavService.getDirectoryContents(path, deep),
      download: (path, format, signal) => webdavService.getFileContents(path, format, { signal, versioned: true }),
    }, control, update)
  })().then(
    () => publish(scope, {}),
    (error: unknown) => publish(scope, control.signal.aborted ? {} : { error: error instanceof Error ? error.message : String(error) }),
  ).finally(unsubscribe)
}

export function toggleIndexPause(scope: string) {
  const job = indexBuildState(scope).job
  if (!job) return
  if (job.paused) job.control.resume()
  else job.control.pause()
  publish(scope, { job: { ...job, paused: !job.paused } })
}

export function cancelIndexBuild(scope: string) {
  const job = indexBuildState(scope).job
  if (!job) return
  job.control.cancel()
  publish(scope, { job: { ...job, cancelling: true } })
}
