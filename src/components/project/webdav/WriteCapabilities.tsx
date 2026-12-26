import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { webdavService } from '@/services/webdavService'
import { DAV_CAPABILITY_EVENT, readDavCapabilities } from '@/services/webdav/capabilities'
import { webdavTargetKey } from '@/services/webdavProxyUtils'
import { importDirOf } from '@/services/import/saveImported'
import type { WebDAVConfig } from '@/stores/configStore'

export function WriteCapabilities({ config, disabled }: { config: WebDAVConfig; disabled: boolean }) {
  const { t } = useTranslation()
  const [running, setRunning] = useState('')
  const [error, setError] = useState('')
  const [, redraw] = useState(0)
  const target = webdavTargetKey(config)
  const sync = (config.syncPath || '/fastReader').replace(/\/+$/, '') || '/'
  const dirs = [...new Set([sync, importDirOf(config).replace(/\/+$/, '') || '/'])]
  useEffect(() => {
    const update = () => redraw(n => n + 1)
    window.addEventListener('storage', update)
    window.addEventListener(DAV_CAPABILITY_EVENT, update)
    return () => {
      window.removeEventListener('storage', update)
      window.removeEventListener(DAV_CAPABILITY_EVENT, update)
    }
  }, [])

  const probe = async (dir: string) => {
    setError('')
    setRunning(dir)
    try {
      if (!webdavService.isInitialized() && !(await webdavService.initialize(config, { readOnly: true })).success) {
        setError(target)
        return
      }
      await webdavService.testWriteCapabilities(target, dir)
    } catch { setError(target) }
    finally { setRunning('') }
  }
  if (disabled) return <p className="t-note text-muted-foreground">{t('davSafety.saveFirst')}</p>
  return (
    <section className="min-w-0 space-y-2" aria-label={t('davSafety.title')}>
      <p className="t-label">{t('davSafety.title')}</p>
      <p className="t-note text-muted-foreground">{t('davSafety.hint')}</p>
      {dirs.map(dir => {
        const c = readDavCapabilities(target, dir)
        return (
          <div key={dir} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border p-3">
            <div className="min-w-0 space-y-1" role="status">
              <p className="break-all">{dir}</p>
              <p className="t-note flex flex-wrap gap-x-3">
                <span>{t('davSafety.create')} · {t(`davSafety.${c.create}`)}</span>
                <span>{t('davSafety.replace')} · {t(`davSafety.${c.replace}`)}</span>
              </p>
              {c.leftovers?.map(path => <p className="t-note break-all text-warning" key={path}>{t('davSafety.leftover')} {path}</p>)}
            </div>
            <Button type="button" variant="outline" size="sm" disabled={!!running}
              aria-label={t('davSafety.probe') + ' ' + dir} onClick={() => void probe(dir)}>
              {running === dir ? t('davSafety.running') : t('davSafety.probe')}
            </Button>
          </div>
        )
      })}
      {error === target && <p role="alert" className="t-note text-destructive">{t('davSafety.error')}</p>}
    </section>
  )
}
