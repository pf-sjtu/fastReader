import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Plus, Settings2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { isReadOnly, sortedLists, type CollectionsDoc } from '@/services/library/collections'
import { useCollectionsStore } from '@/stores/collections'
import { chip } from './chipStyle'
import { TagManageDialog } from './TagManageDialog'

interface Props {
  doc: CollectionsDoc
  /** 标签 → 书数（只算书架上有的书），已按书数排序 */
  tags: { id: string; name: string; count: number }[]
  tag: string | null
  onTag: (id: string | null) => void
  listId: string | null
  onList: (id: string | null) => void
}

/** 标签 chip（单选筛选）+ 书单 chip（进入书单视图）；手机上单行横向滚动，与分类条一致 */
export function CollectionsBar({ doc, tags, tag, onTag, listId, onList }: Props) {
  const { t } = useTranslation()
  const createList = useCollectionsStore((s) => s.createList)
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const [manage, setManage] = useState(false)
  const lists = sortedLists(doc)
  const readonly = isReadOnly(doc)
  const row = '-mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:thin] [&>*]:shrink-0 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0'

  const submit = () => {
    const r = createList(name)
    if (r.error) return void toast.error(t(`collections.errors.${r.error}`))
    setName('')
    setNaming(false)
    if (r.id) onList(r.id)
  }

  if (tags.length === 0 && lists.length === 0 && readonly === false && !naming) {
    // 还没有任何标签与书单：只留一个「新建书单」入口，不占整行
    return (
      <div>
        <Button variant="ghost" size="xs" className="gap-1" onClick={() => setNaming(true)}>
          <Plus className="size-3.5" />
          {t('collections.newList')}
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      {readonly && <p className="t-note text-muted-foreground">{t('collections.readonly')}</p>}
      {tags.length > 0 && (
        <div className={row} role="group" aria-label={t('collections.tagsLabel')}>
          <button type="button" aria-pressed={tag === null} className={chip(tag === null)} onClick={() => onTag(null)}>
            {t('collections.tagAll')}
          </button>
          {tags.map((x) => (
            <button key={x.id} type="button" aria-pressed={tag === x.id} className={chip(tag === x.id)} onClick={() => onTag(tag === x.id ? null : x.id)}>
              {t('collections.tagCount', { name: x.name, count: x.count })}
            </button>
          ))}
          <Button variant="ghost" size="icon-sm" onClick={() => setManage(true)} aria-label={t('collections.manage')} title={t('collections.manage')}>
            <Settings2 className="size-4" />
          </Button>
        </div>
      )}
      <div className={row} role="group" aria-label={t('collections.listsLabel')}>
        {lists.map(({ id, list }) => (
          <button key={id} type="button" aria-pressed={listId === id} className={chip(listId === id)} onClick={() => onList(listId === id ? null : id)}>
            {list.name}
            <span className="ml-1 tabular-nums opacity-70">{Object.keys(list.items).length}</span>
          </button>
        ))}
        {naming ? (
          <form
            className="flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault()
              submit()
            }}
          >
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t('collections.newListPlaceholder')} aria-label={t('collections.newListPlaceholder')} className="h-8 w-36" />
            <Button type="submit" size="xs" disabled={!name.trim()}>
              {t('collections.create')}
            </Button>
            <Button type="button" variant="ghost" size="xs" onClick={() => setNaming(false)}>
              {t('collections.cancel')}
            </Button>
          </form>
        ) : (
          !readonly && (
            <Button variant="ghost" size="xs" className="gap-1" onClick={() => setNaming(true)}>
              <Plus className="size-3.5" />
              {t('collections.newList')}
            </Button>
          )
        )}
      </div>
      {manage && <TagManageDialog tags={tags} onClose={() => setManage(false)} />}
    </div>
  )
}
