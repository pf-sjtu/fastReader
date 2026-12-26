/**
 * 文档导入对话框（add-document-import）：网页网址 / 本地 HTML·DOCX → Markdown → 预览确认 →
 * 写进 WebDAV 书目录（不覆盖）→ 以普通 `.md` 书打开。转换模块在这里按需 import，不进首屏。
 * 预览只以纯文本显示（转换前已经过 sanitizeBookHtml），不把任何 HTML 写进 DOM。
 */
import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { ImportKind } from '@/services/import/importDocument'
import { splitPlainText } from '@/services/pipeline/plainText'
import { alternatePath, importDirOf, importPath, resolveImportTarget, sanitizeImportTitle, saveImported, type ImportSaveIO } from '@/services/import/saveImported'
import { webdavService } from '@/services/webdavService'
import { currentDavTarget, downloadSource } from '@/services/runRecovery/open'
import { webdavTargetKey, webdavTargetToken } from '@/services/webdavProxyUtils'
import type { OpenFileOptions } from '@/services/runRecovery/execution'
import { useConfigStore } from '@/stores/configStore'
import { useLibraryStore } from '@/services/library/libraryStore'
import { triggerTextDownload } from '@/utils/download'

const PREVIEW_CHARS = 2000

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 打开转换好的书（与本地选文件同一流程） */
  onOpen: (file: File, options?: OpenFileOptions) => void
}

type Destination = { target: string; dir: string }
type Preview = { kind: 'preview'; markdown: string; destination: Destination | null }
type Conflict = { kind: 'conflict'; markdown: string; destination: Destination; path: string; alt: string | null }
type Stage = { kind: 'input' } | Preview | Conflict

const toFile = (stem: string, markdown: string) => new File([markdown], `${stem}.md`, { type: 'text/markdown' })

export function ImportDialog({ open, onOpenChange, onOpen }: Props) {
  const { t } = useTranslation()
  const webdav = useConfigStore((s) => s.webdavConfig)
  const [source, setSource] = useState<'url' | ImportKind>('url')
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [stage, setStage] = useState<Stage>({ kind: 'input' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    if (!open) {
      setStage({ kind: 'input' })
      setError(null)
      setBusy(false)
    }
    return () => {
      pending.current?.abort()
      pending.current = null
    }
  }, [open])

  const close = (next: boolean) => {
    // 已发出的 PUT 无法撤销。保存期间拦截 Esc、遮罩与关闭按钮，父级卸载由上面的清理中断。
    if (!next && pending.current) return
    onOpenChange(next)
  }

  const errorText = (e: unknown) => {
    const code = (e as { code?: string })?.code
    if (code) return t(`docImport.fetchError.${code}`, { defaultValue: t('docImport.fetchError.unknown', { code }) })
    const msg = e instanceof Error ? e.message : String(e)
    return msg === 'unsupported' ? t('docImport.unsupported') : msg
  }

  const perform = async (task: (signal: AbortSignal, check: () => void) => Promise<void>, destination?: Destination) => {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    const check = () => {
      signal.throwIfAborted()
      if (!destination) return
      const cfg = useConfigStore.getState().webdavConfig
      if (!cfg.enabled || currentDavTarget() !== destination.target || importDirOf(cfg) !== destination.dir) {
        throw new Error(t('docImport.checkUnknown'))
      }
    }
    setBusy(true)
    setError(null)
    try {
      check()
      await task(signal, check)
    } catch (e) {
      if (!signal.aborted) setError(errorText(e))
    } finally {
      if (pending.current === controller) {
        pending.current = null
        setBusy(false)
      }
    }
  }

  const convert = (run: (mod: typeof import('@/services/import/importDocument'), signal: AbortSignal) => Promise<{ title: string; markdown: string }>) => {
    const destination = webdav.enabled && webdavService.isInitialized()
      ? { target: webdavTargetKey(webdav), dir: importDirOf(webdav) } : null
    return perform(async (signal, check) => {
      const mod = await import('@/services/import/importDocument')
      check()
      const doc = await run(mod, signal)
      check()
      setTitle(doc.title)
      setStage({ kind: 'preview', markdown: doc.markdown, destination })
    }, destination ?? undefined)
  }

  const onPickFile = (file: File | undefined) => {
    if (!file) return
    void convert(async (mod) => {
      if (mod.importKindOf(file.name) !== source) throw new Error('unsupported')
      return mod.importFromFile(file)
    })
  }

  const finish = (stem: string, markdown: string, dav?: OpenFileOptions['dav']) => {
    if (!dav) toast.warning(t('docImport.notKept'), { duration: 10_000 })
    else void useLibraryStore.getState().refresh()
    onOpenChange(false)
    onOpen(toFile(stem, markdown), dav ? { dav } : undefined)
  }

  const save = (stage: Preview | Conflict) => {
    const { markdown, destination } = stage
    const stem = sanitizeImportTitle(title) || 'untitled'
    if (!destination) return finish(stem, markdown)
    const { dir, target } = destination
    return perform(async (_, check) => {
      const token = await webdavTargetToken(target)
      let snapshot: Promise<Set<string> | null> | undefined
      const io: ImportSaveIO = {
        listNames: async folder => {
          check()
          if (folder !== dir) return null
          return snapshot ??= webdavService.listNames(dir, token)
        },
        exists: (path) => {
          check()
          return webdavService.existsStatus(path, token)
        },
        create: async (path, data) => {
          check()
          const result = await webdavService.putFileContents(path, data, false, undefined, token, { directory: dir, interactive: true })
          if (result.success) return 'ok'
          if (result.status === 409) throw new Error(t('docImport.checkUnknown'))
          if (result.status === 428) throw new Error(t('davSafety.blocked'))
          return result.status === 412 ? 'conflict' : { error: result.error ?? 'PUT failed' }
        },
      }
      const conflict = async (path: string, name: string) => {
        const alt = await alternatePath(io, dir, name)
        check()
        setStage({ kind: 'conflict', markdown, path, alt, destination })
      }
      let path: string
      let renamed = false
      if (stage.kind === 'conflict') {
        if (!stage.alt) return
        path = stage.alt
        renamed = true
      } else {
        const resolved = await resolveImportTarget(io, dir, stem, t(source === 'url' ? 'docImport.suffixWeb' : 'docImport.suffixFile'))
        check()
        if (resolved.kind === 'unknown') return setError(t('docImport.checkUnknown'))
        path = importPath(dir, resolved.stem)
        if (resolved.kind === 'md-exists') return conflict(path, resolved.stem)
        renamed = resolved.renamed
      }
      const result = await saveImported(io, path, markdown)
      check()
      const name = path.split('/').pop()!.slice(0, -3)
      if (result.kind === 'saved') {
        if (renamed) toast.info(t('docImport.renamed', { name: name + '.md' }), { duration: 8000 })
        return finish(name, markdown, { path, target })
      }
      if (stage.kind === 'conflict') return setError(result.kind === 'conflict' ? t('docImport.conflictAgain') : result.error)
      if (result.kind === 'conflict') return conflict(path, name)
      setError(t('docImport.saveFailed', { error: result.error }))
    }, destination)
  }

  const openExisting = ({ path, destination }: Conflict) => perform(async (signal, check) => {
    const name = path.split('/').pop() ?? path
    const r = await downloadSource(path, name, destination.target, { signal })
    check()
    if (!r) return setError(t('docImport.checkUnknown'))
    if (!r.success || !r.data) return setError(r.error ?? t('docImport.downloadFailed'))
    onOpenChange(false)
    onOpen(r.data, { dav: { path, target: destination.target } })
  }, destination)

  const chapters = stage.kind === 'preview' ? splitPlainText(stage.markdown, title).length : 0

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent data-testid="import-dialog" className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('docImport.title')}</DialogTitle>
          <DialogDescription className="break-words">{t('docImport.description')}</DialogDescription>
        </DialogHeader>

        {stage.kind === 'input' && (
          <Tabs className="min-w-0" value={source} onValueChange={(value) => {
            if (value === 'url' || value === 'html' || value === 'docx') {
              setError(null)
              setSource(value)
            }
          }}>
            <TabsList aria-label={t('docImport.title')} className="h-auto w-full flex-wrap">
              <TabsTrigger value="url" disabled={busy} className="h-8">
                {t('docImport.sourceUrl')}
              </TabsTrigger>
              <TabsTrigger value="html" disabled={busy} className="h-8">HTML</TabsTrigger>
              <TabsTrigger value="docx" disabled={busy} className="h-8">DOCX</TabsTrigger>
            </TabsList>
            <TabsContent value="url">
              <form
                className="min-w-0 space-y-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  const target = url.trim()
                  if (target) void convert((mod, signal) => mod.importFromUrl(target, signal))
                }}
              >
                <Label htmlFor="import-url">{t('docImport.urlLabel')}</Label>
                <div className="flex min-w-0 gap-2">
                  <Input id="import-url" className="min-w-0 flex-1" type="url" inputMode="url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} disabled={busy} />
                  <Button type="submit" disabled={busy || !url.trim()}>
                    {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : t('docImport.fetch')}
                  </Button>
                </div>
              </form>
            </TabsContent>
            {(['html', 'docx'] as const).map((kind) => (
              <TabsContent key={kind} value={kind} className="space-y-2">
                <p className="t-note text-muted-foreground break-words">{t('docImport.fileHint')}</p>
                <Button variant="outline" disabled={busy} onClick={() => fileRef.current?.click()}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : t('docImport.pickFile') + ' · ' + kind.toUpperCase()}
                </Button>
                <input ref={fileRef} type="file" accept={kind === 'html' ? '.html,.htm,.xhtml' : '.docx'} className="hidden" onChange={(e) => {
                  onPickFile(e.target.files?.[0])
                  e.target.value = ''
                }} />
              </TabsContent>
            ))}
          </Tabs>
        )}

        {stage.kind === 'preview' && (
          <div className="min-w-0 space-y-2">
            <Label htmlFor="import-title">{t('docImport.titleLabel')}</Label>
            <Input id="import-title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
            <p className="t-note text-muted-foreground break-words" data-testid="import-summary">
              {t('docImport.summary', { chapters, chars: stage.markdown.length })}
            </p>
            <pre className="t-note max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted p-2" data-testid="import-preview">
              {stage.markdown.slice(0, PREVIEW_CHARS)}
            </pre>
            {!stage.destination && <p className="t-note text-warning break-words">{t('docImport.notConfigured')}</p>}
          </div>
        )}

        {stage.kind === 'conflict' && (
          <p className="min-w-0 break-words">{t('docImport.conflict', { name: stage.path.split('/').pop() })}</p>
        )}

        {error && <p className="t-note text-destructive break-words" role="alert">{error}</p>}

        <DialogFooter className="min-w-0 flex-wrap">
          <Button variant="ghost" onClick={() => close(false)} disabled={busy}>
            {t('common.cancel')}
          </Button>
          {stage.kind !== 'input' && <Button variant="outline" disabled={busy} onClick={() =>
            triggerTextDownload(stage.markdown, (sanitizeImportTitle(title) || 'untitled') + '.md', 'text/markdown;charset=utf-8', false)
          }>{t('davSafety.download')}</Button>}
          {stage.kind !== 'input' && stage.destination && error && <Button variant="outline" disabled={busy}
            onClick={() => finish(sanitizeImportTitle(title) || 'untitled', stage.markdown)}>{t('docImport.openOnly')}</Button>}
          {stage.kind === 'preview' && (
            <Button onClick={() => void save(stage)} disabled={busy || !sanitizeImportTitle(title)} data-testid="import-confirm">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {t(stage.destination ? 'docImport.saveAndOpen' : 'docImport.openOnly')}
            </Button>
          )}
          {stage.kind === 'conflict' && (
            <>
              <Button variant="outline" className="h-auto whitespace-normal" onClick={() => void openExisting(stage)} disabled={busy}>
                {t('docImport.openExisting')}
              </Button>
              {stage.alt && (
                <Button className="h-auto max-w-full whitespace-normal break-all" onClick={() => void save(stage)} disabled={busy}>
                  {t('docImport.saveAs', { name: stage.alt.split('/').pop() })}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
