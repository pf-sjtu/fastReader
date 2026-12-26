import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useCollectionsStore } from '@/stores/collections'
import { confirmAction } from '@/lib/confirmAction'

interface Props {
  tags: { id: string; name: string; count: number }[]
  onClose: () => void
}

/** 标签管理：重命名（只改标签本身）与删除（确认后从所有书上摘掉） */
export function TagManageDialog({ tags, onClose }: Props) {
  const { t } = useTranslation()
  const rename = useCollectionsStore((s) => s.renameTag)
  const remove = useCollectionsStore((s) => s.deleteTag)
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null)

  const fail = (error: string | null) => {
    if (error) toast.error(t(`collections.errors.${error}`))
    return !error
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      {/* 保留 grid-cols-1：长标签名不能把弹窗撑出视口 */}
      <DialogContent className="max-h-[85dvh] grid-cols-1 overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('collections.manage')}</DialogTitle>
          <DialogDescription>{t('collections.manageDesc')}</DialogDescription>
        </DialogHeader>
        {tags.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('collections.manageEmpty')}</p>
        ) : (
          <ul className="min-w-0 space-y-1.5">
            {tags.map((x) => (
              <li key={x.id} className="flex min-w-0 items-center gap-2">
                {editing?.id === x.id ? (
                  <form
                    className="flex min-w-0 flex-1 items-center gap-1"
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (fail(rename(x.id, editing.value))) setEditing(null)
                    }}
                  >
                    <Input autoFocus value={editing.value} onChange={(e) => setEditing({ id: x.id, value: e.target.value })} aria-label={t('collections.rename')} className="h-8 min-w-0 flex-1" />
                    <Button type="submit" size="xs">
                      {t('collections.save')}
                    </Button>
                    <Button type="button" variant="ghost" size="xs" onClick={() => setEditing(null)}>
                      {t('collections.cancel')}
                    </Button>
                  </form>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 truncate text-sm">{x.name}</span>
                    <span className="text-xs tabular-nums text-muted-foreground">{x.count}</span>
                    <Button variant="ghost" size="xs" onClick={() => setEditing({ id: x.id, value: x.name })}>
                      {t('collections.rename')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      className="text-destructive"
                      onClick={async () => {
                        const { doc } = useCollectionsStore.getState()
                        const action = t('actions.deleteTag')
                        const description = t('collections.deleteTagConfirm', { name: x.name, count: x.count })
                        if (!await confirmAction({ title: action, description, action })) return
                        if (doc !== useCollectionsStore.getState().doc) return toast.info(t('actions.changed'))
                        fail(remove(x.id))
                      }}
                    >
                      {t('collections.delete')}
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )
}
