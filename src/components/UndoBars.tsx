import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { dismissUndo, useUndoItems } from '@/lib/undo'
import { Button } from './ui/button'

function UndoBar({ id, message, undo }: ReturnType<typeof useUndoItems.getState>['items'][number]) {
  const { t } = useTranslation()
  const [hover, setHover] = useState(false)
  const [focused, setFocused] = useState(false)
  useEffect(() => {
    if (hover || focused) return
    const timer = setTimeout(() => dismissUndo(id), 8000)
    return () => clearTimeout(timer)
  }, [id, hover, focused])
  return (
    <div className="pointer-events-auto flex items-center gap-3 rounded-md border bg-popover p-3 text-sm text-popover-foreground shadow-lg"
      onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{message}</span>
      <Button size="sm" variant="outline" onClick={async () => {
        dismissUndo(id)
        try { await undo() } catch { toast.error(t('actions.undoFailed')) }
      }}>{t('actions.undo')}</Button>
    </div>
  )
}

// 书籍详情是模态框，外部提示条无法接收焦点。关闭详情后将未过期的撤销入口带回主页面。
function activeDialog() {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][data-state="open"]')).at(-1)
}

export function UndoBars() {
  const items = useUndoItems(s => s.items)
  const [dialog, setDialog] = useState<HTMLElement>()
  const visible = items.length > 0
  useEffect(() => {
    if (!visible) return
    setDialog(activeDialog())
    const observer = new MutationObserver(() => setDialog(activeDialog()))
    observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ['data-state'] })
    return () => observer.disconnect()
  }, [visible])
  if (!visible) return null
  const bars = <div role="status" className="grid max-h-[50dvh] gap-2 overflow-y-auto">
    {items.map(item => <UndoBar key={item.id} {...item} />)}
  </div>
  return dialog?.isConnected ? createPortal(<div className="sticky bottom-0 z-50">{bars}</div>, dialog)
    : <div className="fixed inset-x-4 bottom-5 z-50 mx-auto max-w-md">{bars}</div>
}
