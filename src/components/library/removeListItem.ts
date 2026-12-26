import { toast } from 'sonner'
import i18n from '@/i18n'
import { offerUndo } from '@/lib/undo'
import { useCollectionsStore } from '@/stores/collections'

export function removeListItem(listId: string, bookId: string) {
  const state = useCollectionsStore.getState()
  const list = state.doc.lists[listId]
  const item = list?.items[bookId]
  if (!item) return
  const error = state.removeFromList(listId, bookId)
  if (error) return toast.error(i18n.t(`collections.errors.${error}`))
  offerUndo(i18n.t('actions.removed', { name: list.name, title: item.title }), () => {
    const issue = useCollectionsStore.getState().restoreListItem(listId, bookId, item)
    if (issue) toast.error(i18n.t(`collections.errors.${issue}`))
  })
}
