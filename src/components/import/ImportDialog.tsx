/**
 * 文档导入对话框（add-document-import）：网页网址 / 本地 HTML·DOCX → Markdown → 预览确认 →
 * 写进 WebDAV 书目录（不覆盖）→ 以普通 `.md` 书打开。转换模块在这里按需 import，不进首屏。
 * 预览只以纯文本显示（转换前已经过 sanitizeBookHtml），不把任何 HTML 写进 DOM。
 */
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { splitPlainText } from '@/services/pipeline/plainText'
import { alternatePath, importDirOf, importPath, resolveImportTarget, sanitizeImportTitle, saveImported, type ImportSaveIO } from '@/services/import/saveImported'
import { webdavService } from '@/services/webdavService'
import { useConfigStore } from '@/stores/configStore'
import { useLibraryStore } from '@/services/library/libraryStore'

const PREVIEW_CHARS = 2000

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 打开转换好的书（与本地选文件同一流程） */
  onOpen: (file: File) => void
}

type Stage = { kind: 'input' } | { kind: 'preview'; markdown: string } | { kind: 'conflict'; markdown: string; path: string; alt: string | null }

const davIO: ImportSaveIO = {
  exists: (p) => webdavService.existsStatus(p),
  create: async (p, data) => {
    const r = await webdavService.putFileContents(p, data, false)
    if (r.success) return 'ok'
    return (r as { status?: number }).status === 412 ? 'conflict' : { error: r.error ?? 'PUT failed' }
  },
}

const toFile = (stem: string, markdown: string) => new File([markdown], `${stem}.md`, { type: 'text/markdown' })

export function ImportDialog({ open, onOpenChange, onOpen }: Props) {
  const { t } = useTranslation()
  const webdav = useConfigStore((s) => s.webdavConfig)
  const [source, setSource] = useState<'url' | 'file'>('url')
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [stage, setStage] = useState<Stage>({ kind: 'input' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const davReady = webdav.enabled && webdavService.isInitialized()

  const reset = () => {
    setStage({ kind: 'input' })
    setError(null)
    setBusy(false)
  }
  const close = (next: boolean) => {
    if (!next) reset()
    onOpenChange(next)
  }

  const errorText = (e: unknown) => {
    const code = (e as { code?: string })?.code
    if (code) return t(`docImport.fetchError.${code}`, { defaultValue: t('docImport.fetchError.unknown', { code }) })
    const msg = e instanceof Error ? e.message : String(e)
    return msg === 'unsupported' ? t('docImport.unsupported') : msg
  }

  const convert = async (run: (mod: typeof import('@/services/import/importDocument')) => Promise<{ title: string; markdown: string }>) => {
    setBusy(true)
    setError(null)
    try {
      const mod = await import('@/services/import/importDocument')
      const doc = await run(mod)
      setTitle(doc.title)
      setStage({ kind: 'preview', markdown: doc.markdown })
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const onPickFile = (file: File | undefined) => {
    if (!file) return
    void convert(async (mod) => {
      if (!mod.importKindOf(file.name)) throw new Error('unsupported')
      return mod.importFromFile(file)
    })
  }

  const finish = (stem: string, markdown: string, saved: boolean) => {
    if (!saved) toast.warning(t('docImport.notKept'), { duration: 10_000 })
    else void useLibraryStore.getState().refresh()
    close(false)
    onOpen(toFile(stem, markdown))
  }

  const confirm = async (markdown: string) => {
    const stem = sanitizeImportTitle(title) || 'untitled'
    if (!davReady) return finish(stem, markdown, false)
    setBusy(true)
    setError(null)
    const dir = importDirOf(webdav)
    // 先按主干名查书目录：与已有 .epub/.pdf/.txt 同主干就强制改名（否则共用书 id 与云端摘要）；
    // 查不清就不写——不依赖服务器是否支持 If-None-Match
    const target = await resolveImportTarget(davIO, dir, stem, t(source === 'url' ? 'docImport.suffixWeb' : 'docImport.suffixFile'))
    if (target.kind === 'unknown') {
      setBusy(false)
      return setError(t('docImport.checkUnknown'))
    }
    const path = importPath(dir, target.stem)
    if (target.kind === 'md-exists') {
      const alt = await alternatePath(davIO, dir, target.stem)
      setBusy(false)
      return setStage({ kind: 'conflict', markdown, path, alt })
    }
    const r = await saveImported(davIO, path, markdown)
    setBusy(false)
    if (r.kind === 'saved') {
      if (target.renamed) toast.info(t('docImport.renamed', { name: `${target.stem}.md` }), { duration: 8000 })
      return finish(target.stem, markdown, true)
    }
    if (r.kind === 'conflict') return setStage({ kind: 'conflict', markdown, path, alt: await alternatePath(davIO, dir, target.stem) })
    toast.error(t('docImport.saveFailed', { error: r.error }))
    finish(target.stem, markdown, false)
  }

  const openExisting = async (path: string) => {
    setBusy(true)
    const name = path.split('/').pop() ?? path
    const r = await webdavService.downloadFileAsFile(path, name)
    setBusy(false)
    if (!r.success || !r.data) return setError(r.error ?? t('docImport.downloadFailed'))
    close(false)
    onOpen(r.data)
  }

  const saveAs = async (markdown: string, alt: string) => {
    setBusy(true)
    const r = await saveImported(davIO, alt, markdown)
    setBusy(false)
    const stem = (alt.split('/').pop() ?? alt).replace(/\.md$/, '')
    if (r.kind === 'saved') return finish(stem, markdown, true)
    setError(r.kind === 'conflict' ? t('docImport.conflictAgain') : r.error)
  }

  const chapters = stage.kind === 'preview' ? splitPlainText(stage.markdown, title).length : 0

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent data-testid="import-dialog" className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('docImport.title')}</DialogTitle>
          <DialogDescription className="break-words">{t('docImport.description')}</DialogDescription>
        </DialogHeader>

        {stage.kind === 'input' && (
          <div className="min-w-0 space-y-3">
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant={source === 'url' ? 'default' : 'outline'} onClick={() => setSource('url')}>
                {t('docImport.sourceUrl')}
              </Button>
              <Button size="sm" variant={source === 'file' ? 'default' : 'outline'} onClick={() => setSource('file')}>
                {t('docImport.sourceFile')}
              </Button>
            </div>
            {source === 'url' ? (
              <form
                className="min-w-0 space-y-2"
                onSubmit={(e) => {
                  e.preventDefault()
                  const target = url.trim()
                  if (target) void convert((mod) => mod.importFromUrl(target))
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
            ) : (
              <div className="space-y-2">
                <p className="t-note text-muted-foreground break-words">{t('docImport.fileHint')}</p>
                <Button variant="outline" disabled={busy} onClick={() => fileRef.current?.click()}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : t('docImport.pickFile')}
                </Button>
                <input ref={fileRef} type="file" accept=".html,.htm,.xhtml,.docx" className="hidden" onChange={(e) => onPickFile(e.target.files?.[0])} />
              </div>
            )}
          </div>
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
            {!davReady && <p className="t-note text-warning break-words">{t('docImport.notConfigured')}</p>}
          </div>
        )}

        {stage.kind === 'conflict' && (
          <p className="min-w-0 break-words">{t('docImport.conflict', { name: stage.path.split('/').pop() })}</p>
        )}

        {error && <p className="t-note text-destructive break-words" role="alert">{error}</p>}

        <DialogFooter>
          <Button variant="ghost" onClick={() => close(false)} disabled={busy}>
            {t('common.cancel')}
          </Button>
          {stage.kind === 'preview' && (
            <Button onClick={() => void confirm(stage.markdown)} disabled={busy || !sanitizeImportTitle(title)} data-testid="import-confirm">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {t(davReady ? 'docImport.saveAndOpen' : 'docImport.openOnly')}
            </Button>
          )}
          {stage.kind === 'conflict' && (
            <>
              <Button variant="outline" className="h-auto whitespace-normal" onClick={() => void openExisting(stage.path)} disabled={busy}>
                {t('docImport.openExisting')}
              </Button>
              {stage.alt && (
                <Button className="h-auto whitespace-normal" onClick={() => void saveAs(stage.markdown, stage.alt!)} disabled={busy}>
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
