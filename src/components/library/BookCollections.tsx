import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { bookIdOfEntry } from '@/services/library/bookId'
import { isReadOnly, sortedLists, tagCounts, tagsOfBook } from '@/services/library/collections'
import type { LibraryEntry } from '@/services/library/types'
import { useCollectionsStore } from '@/stores/collections'
import { SELECT_CLASS } from './chipStyle'
import { removeListItem } from './removeListItem'

/** 书籍详情里的标签与书单编辑：真实条目与虚拟条目一视同仁（都按云端书目 id 指书） */
export function BookCollections({ entry }: { entry: LibraryEntry }) {
  const { t } = useTranslation()
  const doc = useCollectionsStore((s) => s.doc)
  const { addTag, removeTag, addToList } = useCollectionsStore.getState()
  const [text, setText] = useState('')
  const listId = useId()
  const bookId = bookIdOfEntry(entry)
  const readonly = isReadOnly(doc)
  const mine = tagsOfBook(doc, bookId)
  const suggestions = tagCounts(doc).filter((x) => !mine.some((m) => m.id === x.id))
  const lists = sortedLists(doc)
  const inLists = lists.filter(({ list }) => list.items[bookId])
  const notIn = lists.filter(({ list }) => !list.items[bookId])
  const fail = (error: string | null) => {
    if (error) toast.error(t(`collections.errors.${error}`))
    return !error
  }

  return (
    <section className="space-y-2" aria-label={t('collections.tagsOfBook')}>
      <ul className="flex flex-wrap gap-1" aria-label={t('collections.tagsOfBook')}>
        {mine.map((x) => (
          <li key={x.id} className="inline-flex items-center gap-0.5 rounded-full bg-muted py-0.5 pl-2.5 pr-1 text-xs">
            <span className="max-w-40 truncate">{x.name}</span>
            {!readonly && (
              <button
                type="button"
                className="rounded-full p-0.5 hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                aria-label={t('collections.removeTag', { name: x.name })}
                onClick={() => removeTag(bookId, x.id)}
              >
                <X className="size-3" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {!readonly && (
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            if (fail(addTag(bookId, text))) setText('')
          }}
        >
          <Input value={text} onChange={(e) => setText(e.target.value)} list={listId} placeholder={t('collections.tagPlaceholder')} aria-label={t('collections.tagPlaceholder')} className="h-8 min-w-0 flex-1" />
          <datalist id={listId}>
            {suggestions.map((x) => (
              <option key={x.id} value={x.name} />
            ))}
          </datalist>
          <Button type="submit" size="xs" disabled={!text.trim()}>
            {t('collections.addTag')}
          </Button>
        </form>
      )}

      {inLists.length > 0 && (
        <ul className="flex flex-wrap gap-1" aria-label={t('collections.inLists')}>
          {inLists.map(({ id, list }) => (
            <li key={id} className="inline-flex items-center gap-0.5 rounded-md border py-0.5 pl-2 pr-1 text-xs">
              <span className="max-w-40 truncate">{list.name}</span>
              {!readonly && (
                <button
                  type="button"
                  className="rounded-full p-0.5 hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                  aria-label={`${t('collections.remove')} ${list.name}`}
                  onClick={() => removeListItem(id, bookId)}
                >
                  <X className="size-3" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!readonly && notIn.length > 0 && (
        <select
          aria-label={t('collections.addToList')}
          className={SELECT_CLASS}
          value=""
          onChange={(e) => {
            const target = lists.find(({ id }) => id === e.target.value)
            if (target && fail(addToList(target.id, bookId, entry.title))) toast.success(t('collections.addedToList', { name: target.list.name }))
          }}
        >
          <option value="">{t('collections.addToList')}…</option>
          {notIn.map(({ id, list }) => (
            <option key={id} value={id}>
              {list.name}
            </option>
          ))}
        </select>
      )}
    </section>
  )
}
