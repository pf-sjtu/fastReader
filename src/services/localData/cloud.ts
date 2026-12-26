import type { NotesFile } from '@/notes/notes'
import { useConfigStore } from '@/stores/configStore'
import type { StudyData } from '@/study/persistence'
import { ARTIFACT_DIR, artifactTarget, bookFolderOf, createArtifactIO, parseEnvelopeText } from '../artifacts'
import { sanitizeCollections } from '../library/collections'
import { sharedApi } from '../shared/api'
import { deepEqual } from '../shared/mergeThreeWay'
import { getSavedSection } from '../shared/sharedState'
import { webdavService } from '../webdavService'
import { webdavTargetToken } from '../webdavProxyUtils'
import { addNotes, addQuiz, addReview } from './local'
import type { Backup } from './format'
import { hasPersonalData } from './restore'

export function destination() {
  const { enabled, syncPath } = useConfigStore.getState().webdavConfig
  return (enabled
    ? '笔记、答题和复习将在打开对应书籍时同步到 WebDAV 目录 ' + (syncPath || '/fastReader')
    : '笔记、答题和复习先保存在本机，以后启用 WebDAV 时会上传') + '。标签和书单会写入共享状态。'
}

async function checkCollections(data: Backup, fresh: boolean) {
  const state = await sharedApi.getState()
  const remote = state.sections.collections
  const doc = sanitizeCollections(remote?.data)
  if (doc.version !== 1 || state.writable === false) throw new Error('共享状态只读，不能恢复标签与书单')
  if (fresh && hasPersonalData({ ...data, collections: doc })) throw new Error('已有手写数据，请改用合并恢复')
  // 已加载的共享基线必须仍是服务端当前版。变更留给正常的 resync 处理，预览不能改 store。
  const base = getSavedSection('collections')
  if (remote && !deepEqual(sanitizeCollections(base), doc)) throw new Error('共享状态已变化，请刷新后重新预览')
  if (!remote && base && hasPersonalData({ notes: [], study: [], review: [], collections: sanitizeCollections(base) })) {
    throw new Error('共享状态已变化，请刷新后重新预览')
  }
  return remote?.rev ?? 0
}

export async function includeCloud(data: Backup, backup: Backup, fresh: boolean, target: string) {
  const cfg = useConfigStore.getState().webdavConfig
  const versions: unknown[] = [target, cfg.enabled]
  if (fresh || Object.keys(backup.collections.tags).length || Object.keys(backup.collections.lists).length) {
    versions.push(await checkCollections(data, fresh))
  }
  if (!cfg.enabled) return versions
  if (!webdavService.isInitialized()) {
    const init = await webdavService.initialize(cfg, { readOnly: true })
    if (!init.success) throw new Error('无法连接当前 WebDAV，未恢复')
  }
  const io = createArtifactIO()
  if (!io?.readVersion || target !== artifactTarget()) throw new Error('WebDAV 不可用或已切换')
  const root = (cfg.syncPath || '/fastReader').replace(/\/+$/, '') + '/' + ARTIFACT_DIR
  const folders = new Set<string>()
  for (const entry of [...backup.notes, ...backup.review, ...backup.study]) {
    if (entry.bookKey) folders.add(bookFolderOf(entry.bookKey))
  }
  // 只有全新环境和旧的无书名答题记录需要扫描全部书目录。普通合并只读相关书。
  if (fresh || backup.study.some(v => !v.bookKey)) {
    const list = await webdavService.getDirectoryContents(root, false, await webdavTargetToken(target))
    if (list.status !== 404 && (!list.success || !list.data)) throw new Error('无法核对云端手写数据')
    for (const item of list.data ?? []) {
      if (item.type !== 'directory') continue
      if (!item.basename || /[/\\]/.test(item.basename) || /^\.{1,2}$/.test(item.basename)) throw new Error('云端书目录异常')
      folders.add(item.basename)
    }
  }
  for (const folder of [...folders].sort()) {
    for (const kind of ['notes', 'review', 'study'] as const) {
      const path = root + '/' + folder + '/' + kind + '.json.gz'
      const file = await io.readVersion(path)
      if (!file) continue
      const parsed = parseEnvelopeText(file.text, kind)
      if (parsed.status !== 'ok' || bookFolderOf(parsed.env.bookKey) !== folder) throw new Error('无法识别云端存档')
      const { bookKey, data: value, inputsFp } = parsed.env
      versions.push([path, file.etag, file.text])
      if (kind === 'notes') addNotes(data, bookKey, value as NotesFile)
      if (kind === 'review') addReview(data, bookKey, value)
      if (kind === 'study') {
        const study = value as StudyData
        if (!study || typeof study !== 'object') throw new Error('云端自测格式无效')
        const fp = study.quizFp || study.fp || inputsFp
        if (!study.quiz && !Object.keys(study.answers ?? {}).length) continue
        if (typeof fp !== 'string' || !fp.trim() || !study.quiz) throw new Error('云端题集或指纹缺失，不能安全恢复')
        const keys = backup.study.filter(v => v.bookKey === bookKey || (!v.bookKey && (v.quizFp === fp || v.key === fp))).map(v => v.key)
        for (const key of keys.length ? keys : [fp]) {
          addQuiz(data, key, { ...study, quizFp: fp, updatedAt: study.updatedAt ?? parsed.env.updatedAt }, bookKey)
        }
      }
    }
  }
  return versions
}
