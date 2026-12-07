// 服务商创建 / 编辑向导：① 选择服务商 → ② 凭据与模型。草稿在本地，点保存才写入 store；有未保存改动时关闭需确认
// 父组件每次打开时换 key 重新挂载，草稿从 props 初始化
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import type { ProviderEntry, ProviderModel } from '../../../types/ai'
import { restoreAIState, snapshotAIState, useAIConfigStore } from '../../../stores/ai-config'
import { sameProviderScope } from '../../../services/shared/credentialScope'
import { flushSection, getSavedSection, useSyncStatusStore } from '../../../services/shared/sharedState'
import type { CatalogState } from './useCatalog'
import { WizardPresetStep, type PresetChoice } from './WizardPresetStep'
import { WizardCredentialsStep, type FetchState, type WizardDraft } from './WizardCredentialsStep'
import {
  checkBaseUrl,
  describeFetchError,
  fetchProviderModelIds,
  nameFromBaseUrl,
  parseModelIds,
  reconcileActiveModel,
} from './provider-utils'

/** 预览时模型不多就默认全选（最终列表以保存后的自动同步为准） */
const AUTO_SELECT_LIMIT = 30

type Step = 1 | 2

function initialDraft(provider: ProviderEntry | undefined): WizardDraft {
  if (!provider) {
    return { type: 'openai', name: '', baseUrl: '', apiKey: '', modelIds: [], selected: new Set(), manualIds: '', modelInclude: '' }
  }
  return {
    type: provider.type,
    name: provider.name,
    baseUrl: provider.baseUrl,
    ...(provider.catalogId ? { catalogId: provider.catalogId } : {}),
    apiKey: '',
    modelIds: provider.models.map((m) => m.id),
    selected: new Set(provider.models.map((m) => m.id)),
    manualIds: '',
    modelInclude: (provider.modelFilter?.include ?? []).join(', '),
  }
}

/** 用于脏检查的稳定序列化（Set 转有序数组） */
function snapshot(draft: WizardDraft): string {
  return JSON.stringify({ ...draft, selected: [...draft.selected].sort(), modelIds: [...draft.modelIds].sort() })
}

interface ProviderWizardProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 编辑时传入；不传为新建 */
  provider?: ProviderEntry
  catalog: CatalogState
  /** 保存后回调：父组件据此触发模型自动同步（拉 /models → 实测 → 补元数据） */
  onSaved?: (providerId: string) => void
}

export function ProviderWizard({ open, onOpenChange, provider, catalog, onSaved }: ProviderWizardProps) {
  const { t } = useTranslation()
  const isEdit = !!provider
  const [originalProvider] = useState(provider)
  const [savedId, setSavedId] = useState(provider?.id)
  const [step, setStep] = useState<Step>(isEdit ? 2 : 1)
  const [draft, setDraft] = useState<WizardDraft>(() => initialDraft(provider))
  const [initial] = useState(() => snapshot(initialDraft(provider)))
  const [nameTouched, setNameTouched] = useState(isEdit)
  const [fetchState, setFetchState] = useState<FetchState>({ status: 'idle' })
  const [fetchedAt, setFetchedAt] = useState<string | null>(null)
  const [showManual, setShowManual] = useState(false)
  const [showErrors, setShowErrors] = useState(false)
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [clearKey, setClearKey] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const saveError = useSyncStatusStore((state) => state.writeErrors.ai)

  const baseUrlIssue = checkBaseUrl(draft.type, draft.baseUrl)
  const isDirty = useMemo(() => clearKey || snapshot(draft) !== initial, [clearKey, draft, initial])
  const hasStoredKey = Boolean(originalProvider?.apiKey?.hasSecret || (saveFailed && saveError === 'credential_reentry_required'))
  const sameScope = !!originalProvider && sameProviderScope(originalProvider, { ...draft, id: originalProvider.id })
  const needsKey = hasStoredKey && (!sameScope || (saveFailed && saveError === 'credential_reentry_required'))
  const keyRequired = needsKey && !clearKey && !draft.apiKey.trim()

  const update = (patch: Partial<WizardDraft>) => {
    if ('name' in patch) setNameTouched(true)
    const next = { ...draft, ...patch }
    if ((next.baseUrl !== draft.baseUrl || next.type !== draft.type) && !sameProviderScope(draft, next)) {
      next.apiKey = ''
      setClearKey(false)
      setFetchState({ status: 'idle' })
    }
    if (patch.apiKey) setClearKey(false)
    setDraft(next)
  }

  const handlePick = (choice: PresetChoice) => {
    update({
      type: choice.type,
      baseUrl: choice.baseUrl,
      catalogId: choice.catalogId,
      ...(!nameTouched ? { name: choice.name } : {}),
      // 换了服务商，之前获取的列表不再适用（编辑时保留已有模型）
      modelIds: isEdit ? draft.modelIds.filter((id) => provider.models.some((m) => m.id === id)) : [],
      selected: isEdit ? draft.selected : new Set(),
    })
    setFetchState({ status: 'idle' })
    setShowErrors(false)
    setStep(2)
  }

  const handleFetch = async () => {
    if (baseUrlIssue) {
      setShowErrors(true)
      return
    }
    if (keyRequired) return
    setFetchState({ status: 'loading' })
    const apiKey = draft.apiKey.trim()
    try {
      const ids = await fetchProviderModelIds({
        ...(sameScope && !apiKey && !clearKey ? { providerId: originalProvider.id } : {}),
        type: draft.type,
        baseUrl: draft.baseUrl,
        ...(draft.type !== 'ollama' && (apiKey || clearKey) ? { apiKey } : {}),
      })
      setDraft((prev) => {
        const fetched = new Set(ids)
        const modelIds = [...ids, ...prev.modelIds.filter((id) => !fetched.has(id))]
        const selected =
          prev.selected.size === 0 && ids.length <= AUTO_SELECT_LIMIT ? new Set(ids) : new Set(prev.selected)
        return { ...prev, modelIds, selected }
      })
      setFetchedAt(new Date().toISOString())
      setFetchState({ status: 'done', count: ids.length })
    } catch (error) {
      setFetchState({ status: 'error', message: describeFetchError(error, t) })
      setShowManual(true)
    }
  }

  const handleSave = async () => {
    if (baseUrlIssue) {
      setShowErrors(true)
      toast.error(t(`aiProvider.wizard.baseUrlIssue.${baseUrlIssue}`))
      return
    }
    if (keyRequired || saving) return
    const store = useAIConfigStore.getState()
    const manual = parseModelIds(draft.manualIds)
    const picked = draft.modelIds.filter((id) => draft.selected.has(id))
    const ids = [...new Set([...picked, ...manual])]
    const fetchedSet = new Set(fetchState.status === 'done' ? draft.modelIds : [])
    const existing = new Map((provider?.models ?? []).map((m) => [m.id, m]))
    const models: ProviderModel[] = ids.map(
      (id) =>
        existing.get(id) ?? {
          id,
          enabled: true,
          source: fetchedSet.has(id) && !manual.includes(id) ? 'auto' : 'manual',
        }
    )

    const fields = {
      name: draft.name.trim() || nameFromBaseUrl(draft.baseUrl),
      type: draft.type,
      baseUrl: draft.baseUrl.trim().replace(/\/+$/, ''),
      ...(draft.catalogId ? { catalogId: draft.catalogId } : {}),
      ...(fetchedAt ? { modelsFetchedAt: fetchedAt } : {}),
      modelFilter: (() => {
        const include = draft.modelInclude.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean)
        return include.length > 0 ? { include } : undefined
      })(),
    }

    const before = snapshotAIState()
    const savedBefore = getSavedSection('ai')
    let id: string
    if (savedId && store.getProvider(savedId)) {
      id = savedId
      store.updateProvider(id, { ...fields, catalogId: draft.catalogId, models })
    } else {
      id = store.addProvider({ ...fields, models })
    }

    const apiKey = draft.apiKey.trim()
    if (clearKey) store.setProviderSecret(id, null)
    else if (apiKey && draft.type !== 'ollama') store.setProviderSecret(id, apiKey)

    reconcileActiveModel()
    setSaving(true)
    const saved = await flushSection('ai').catch(() => false)
    setSaving(false)
    setSaveFailed(!saved)
    if (!saved) {
      // 仅当服务端快照未因并发 409 前进时才回滚到保存前快照；若 409 已合入远端新值，则恢复最新已保存快照，避免旧值覆写远端。
      const savedAfter = getSavedSection('ai')
      if (savedAfter && savedAfter !== savedBefore) {
        restoreAIState({ ai: structuredClone(savedAfter as typeof before.ai), pending: new Map() })
      } else {
        restoreAIState(before)
      }
      return
    }
    setSavedId(id)
    toast.success(isEdit ? t('aiProvider.updated') : t('aiProvider.created'))
    onOpenChange(false)
    // 模型列表交给自动同步：用户不必在向导里逐个勾选
    onSaved?.(id)
  }

  // 有未保存改动时关闭（Esc / 点遮罩 / 取消）需二次确认
  const requestClose = () => {
    if (saving) return
    if (isDirty) setConfirmDiscardOpen(true)
    else onOpenChange(false)
  }

  const title = isEdit ? t('aiProvider.editTitle') : t('aiProvider.createTitle')
  const stepTitle = step === 1 ? t('aiProvider.wizard.step1') : t('aiProvider.wizard.step2')

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : requestClose())}>
        <DialogContent className="flex max-h-[90vh] w-[95vw] max-w-2xl flex-col overflow-hidden">
          <DialogHeader>
            <DialogTitle className="pr-6 text-wrap break-words">{title}</DialogTitle>
            <DialogDescription>
              {isEdit
                ? stepTitle
                : t('aiProvider.wizard.stepIndicator', { current: step, total: 2, title: stepTitle })}
            </DialogDescription>
          </DialogHeader>

          <ScrollArea className="max-h-[62vh] min-h-0 flex-1">
            <fieldset className="min-w-0 p-1 pr-3" disabled={saving || fetchState.status === 'loading'}>
              {step === 1 ? (
                <WizardPresetStep catalog={catalog} onPick={handlePick} />
              ) : (
                <WizardCredentialsStep
                  draft={draft}
                  isEdit={isEdit}
                  hasStoredKey={hasStoredKey && !needsKey && !clearKey}
                  canClearKey={hasStoredKey}
                  clearKey={clearKey}
                  keyRequired={keyRequired}
                  onClearKey={() => {
                    update({ apiKey: '' })
                    setClearKey(!clearKey)
                  }}
                  baseUrlIssue={baseUrlIssue}
                  showErrors={showErrors}
                  fetchState={fetchState}
                  showManual={showManual}
                  onChange={update}
                  onFetch={() => void handleFetch()}
                  onShowManual={() => setShowManual(true)}
                />
              )}
            </fieldset>
          </ScrollArea>

          {saveFailed && (
            <p role="alert" className="t-note text-destructive">
              {t(saveError === 'credential_reentry_required' ? 'credentials.reentry' : 'credentials.unsaved')}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
            {step === 2 ? (
              <Button type="button" variant="ghost" size="sm" disabled={saving || fetchState.status === 'loading'} onClick={() => setStep(1)}>
                <ArrowLeft className="mr-1 h-3.5 w-3.5" />
                {isEdit ? t('aiProvider.wizard.changePreset') : t('aiProvider.wizard.back')}
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" size="sm" disabled={saving} onClick={requestClose}>
                {t('common.cancel')}
              </Button>
              {step === 2 && (
                <Button type="button" size="sm" onClick={() => void handleSave()} disabled={saving || keyRequired || fetchState.status === 'loading'}>
                  {saving ? t('credentials.saving') : isEdit ? t('common.save') : t('aiProvider.create')}
                </Button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmDiscardOpen} onOpenChange={setConfirmDiscardOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('aiProvider.discardTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('aiProvider.discardDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('aiProvider.keepEditing')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmDiscardOpen(false)
                onOpenChange(false)
              }}
            >
              {t('aiProvider.discard')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
