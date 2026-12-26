import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useConfirmation } from '@/lib/confirmAction'
import { useUndoItems } from '@/lib/undo'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from './ui/alert-dialog'
import { buttonVariants } from './ui/button'
import { UndoBars } from './UndoBars'

export function ActionDialogs() {
  const { t } = useTranslation()
  const pending = useConfirmation(s => s.pending)
  useEffect(() => () => {
    useConfirmation.getState().pending?.respond(false)
    useUndoItems.setState({ items: [] })
  }, [])
  if (!pending) return <UndoBars />
  return (
    <AlertDialog open onOpenChange={open => { if (!open) pending.respond(false) }}>
      <AlertDialogContent className="max-h-[90dvh] overflow-y-auto [overflow-wrap:anywhere]"
        onCloseAutoFocus={e => {
          e.preventDefault()
          if (pending.trigger instanceof HTMLElement && pending.trigger.isConnected) pending.trigger.focus()
        }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{pending.title}</AlertDialogTitle>
          <AlertDialogDescription className="whitespace-pre-line">{pending.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
          <AlertDialogAction className={buttonVariants({ variant: pending.destructive === false ? 'default' : 'destructive' })}
            onClick={() => pending.respond(true)}>
            {pending.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
