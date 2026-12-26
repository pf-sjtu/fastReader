import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { X } from "lucide-react"
import { Toaster as Sonner, toast, useSonner, type ToasterProps, type ToastT } from "sonner"
import { Button } from "./button"
import { useViewportWidth } from "@/hooks/useViewportWidth"
import { isCompactWidth } from "@/components/workspace/columns"
import { useIsDarkMode } from "@/components/useTheme"

/**
 * Toast 容器的主题必须跟**应用内**的明暗开关走。
 * 这里原先用 next-themes 的 `useTheme()`，但本应用挂的是自研的 ThemeProvider（见 main.tsx），
 * next-themes 的 Provider 从未挂载 → 它永远返回 "system"，toast 配色跟操作系统而不是用户的开关。
 */
const Toaster = ({ ...props }: ToasterProps) => {
  const isDark = useIsDarkMode()
  const width = useViewportWidth()
  const compact = width !== null && isCompactWidth(width)

  const { toasts } = useSonner()
  // 桌面 Sonner 会自行计时，切换布局时等当前队列清空，防止丢掉仍在等待用户确认的操作。
  const [queued, setQueued] = useState(compact)
  useEffect(() => {
    if (!toasts.length) setQueued(compact)
  }, [compact, toasts.length])
  const first = toasts.at(-1)
  if (queued) return first ? <CompactToast key={first.id} item={first} /> : null

  return (
    <Sonner
      theme={isDark ? "dark" : "light"}
      className="toaster group"
      position={compact ? "top-center" : "bottom-right"}
      visibleToasts={compact ? 1 : undefined}
      mobileOffset={{ top: "max(8px, env(safe-area-inset-top))" }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

// visibleToasts 只会隐藏后台条目，计时器仍在跑。紧凑布局只为队首启动计时器。
function CompactToast({ item }: { item: ToastT }) {
  const { t } = useTranslation()
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    if (paused || item.duration === Infinity || item.type === 'loading') return
    const timer = window.setTimeout(() => {
      item.onAutoClose?.(item)
      toast.dismiss(item.id)
    }, item.duration ?? 4000)
    return () => window.clearTimeout(timer)
  }, [item, paused])
  const action = (button: ToastT['action']) => {
    if (!button || typeof button !== 'object' || !('label' in button)) return button
    return <Button size="sm" variant="outline" onClick={event => {
      button.onClick(event)
      if (!event.defaultPrevented) toast.dismiss(item.id)
    }}>{button.label}</Button>
  }
  const description = typeof item.description === 'function' ? item.description() : item.description
  return (
    <section data-compact-toast="" role="status" aria-live="polite"
      className="fixed inset-x-2 top-[max(8px,env(safe-area-inset-top))] z-50 mx-auto max-w-sm">
      <div data-type={item.type} data-testid={item.testId}
        onPointerEnter={e => { if (e.pointerType === 'mouse') setPaused(true) }}
        onPointerLeave={() => setPaused(false)}
        onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}
        className="flex items-start gap-2 rounded-lg border bg-popover p-2 text-sm text-popover-foreground shadow-md">
        <div className="min-w-0 flex-1 break-words">
          {item.jsx ?? (typeof item.title === 'function' ? item.title() : item.title)}
          {description && <div className="text-xs text-muted-foreground">{description}</div>}
          {(item.cancel || item.action) && <div className="mt-1 flex flex-wrap gap-2">{action(item.cancel)}{action(item.action)}</div>}
        </div>
        {item.dismissible !== false && (
          <Button size="icon-sm" variant="ghost" aria-label={t('common.close')} onClick={() => {
            item.onDismiss?.(item)
            toast.dismiss(item.id)
          }}><X className="size-4" /></Button>
        )}
      </div>
    </section>
  )
}

export { Toaster }
