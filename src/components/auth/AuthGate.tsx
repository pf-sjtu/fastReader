// 启动门：会话探测 → 登录 → 拉取共享状态 → （服务端为空时）初始化向导
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'
import { LoginPage } from './LoginPage'
import { sharedApi, SESSION_EXPIRED_EVENT, UnauthorizedError } from '@/services/shared/api'
import { useSyncStatusStore } from '@/services/shared/syncStatus'
import { logger } from '@/lib/logger'

const InitWizard = lazy(() =>
  import('@/components/onboarding/InitWizard').then((m) => ({ default: m.InitWizard }))
)

type GateState = 'checking' | 'login' | 'loading' | 'onboarding' | 'ready' | 'error'

interface AuthGateProps {
  children: ReactNode
}

function LoadingScreen({ label }: { label: string }) {
  return (
    <div className="min-h-screen bg-background flex items-center justify-center">
      <div className="flex items-center gap-2 text-muted-foreground" role="status">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        {label}
      </div>
    </div>
  )
}

export function AuthGate({ children }: AuthGateProps) {
  const { t } = useTranslation()
  const [state, setState] = useState<GateState>('checking')
  const [error, setError] = useState<string | null>(null)
  const autoFlush = useRef<typeof import('@/services/shared/startup').installAutoFlush>(null)
  const setSyncStatus = useSyncStatusStore((s) => s.setStatus)

  const bootstrap = useCallback(async () => {
    setState('loading')
    setError(null)
    try {
      const { loadAll, installAutoFlush } = await import('@/services/shared/startup')
      autoFlush.current = installAutoFlush
      const { initialized } = await loadAll()
      setState(initialized ? 'ready' : 'onboarding')
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        setState('login')
        return
      }
      logger.error('[AuthGate] 拉取共享状态失败:', err)
      setError(err instanceof Error ? err.message : String(err))
      setSyncStatus('error', { error: err instanceof Error ? err.message : String(err) })
      setState('error')
    }
  }, [setSyncStatus])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const authed = await sharedApi.me()
      if (cancelled) return
      if (!authed) {
        setState('login')
        return
      }
      await bootstrap()
    })()
    return () => {
      cancelled = true
    }
  }, [bootstrap])

  // 会话失效（改了密码 / 过期 / 登出于他处）→ 回登录页，而不是让用户继续编辑却写不进去
  useEffect(() => {
    const onExpired = () => setState('login')
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired)
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired)
  }, [])

  // 登录后：定期/聚焦刷新 + 卸载前落盘
  useEffect(() => {
    if (state !== 'ready' && state !== 'onboarding') return
    return autoFlush.current?.()
  }, [state])

  if (state === 'checking' || state === 'loading') return <LoadingScreen label={t('auth.loading')} />

  if (state === 'login') {
    return <LoginPage onSuccess={() => void bootstrap()} />
  }

  if (state === 'onboarding') {
    return <Suspense fallback={<LoadingScreen label={t('common.loading')} />}><InitWizard onDone={bootstrap} /></Suspense>
  }

  if (state === 'error') {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center px-4">
        <div className="max-w-md space-y-3 text-center">
          <p className="text-sm text-destructive">{t('auth.loadFailed')}</p>
          <p className="text-xs text-muted-foreground break-all">{error}</p>
          <button
            type="button"
            className="text-sm underline text-primary"
            onClick={() => void bootstrap()}
          >
            {t('common.retry')}
          </button>
        </div>
      </div>
    )
  }

  return <Suspense fallback={<LoadingScreen label={t('common.loading')} />}>{children}</Suspense>
}
