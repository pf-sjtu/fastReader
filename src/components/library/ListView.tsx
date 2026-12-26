import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ArrowDown, ArrowLeft, ArrowUp, ChevronsUp, Pencil, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { StatusBadge } from '@/components/ui/status-badge'
import { isReadOnly, missingBookIds, sortedItems } from '@/services/library/collections'
import { describeRemoval } from '@/services/library/collectionsSafety'
import type { LibraryEntry } from '@/services/library/types'
import { useCollectionsStore } from '@/stores/collections'
import { confirmAction } from '@/lib/confirmAction'
import { removeListItem } from './removeListItem'
import type { Dashboard } from './useDashboard'
import { DashboardStatus } from './DashboardStatus'

/** 清理确认里最多列出几本 */
const CONFIRM_LIST_MAX = 10

interface Props {
  board?: Dashboard
  visible?: Set<string>
  listId: string
  /** 书架上的书，按 bookId 索引 */
  shelfById: ReadonlyMap<string, LibraryEntry>
  /** 书架上认得出的书 id 全集（含 catalogId 与按路径算的 id 两种，避免 id 漂移被误判失效） */
  shelfIds: ReadonlySet<string>
  /** 云端书目已成功加载且非空：只有此时才标注「已不在书库」 */
  catalogReady: boolean
  /** 在 catalogReady 之上还要求 WebDAV 书库本轮扫描成功且扫到了书：只有此时才允许执行「清理」 */
  cleanupAllowed: boolean
  onBack: () => void
  onOpenBook: (entry: LibraryEntry) => void
  disabled?: boolean
}

/**
 * 书单视图：严格按书单顺序展示，不受书架排序影响。
 * 排序：上移 / 下移 / 置顶按钮（键盘可操作）+ 鼠标拖放。失效成员保留快照书名，由用户逐项移除或整体清理。
 */
export function ListView({ listId, shelfById, shelfIds, catalogReady, cleanupAllowed, onBack, onOpenBook, disabled, board, visible }: Props) {
  const { t } = useTranslation()
  const doc = useCollectionsStore((s) => s.doc)
  const { renameList, deleteList, moveInList, purgeBooks } = useCollectionsStore.getState()
  const [renaming, setRenaming] = useState<string | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  const list = doc.lists[listId]
  const readonly = isReadOnly(doc)
  if (!list) {
    return (
      <Button variant="ghost" size="sm" className="gap-1" onClick={onBack}>
        <ArrowLeft className="size-4" />
        {t('collections.listBack')}
      </Button>
    )
  }
  const items = sortedItems(list)
  const missing = missingBookIds(doc, shelfIds, catalogReady)
  const missingCount = missing.size
  const fail = (error: string | null) => {
    if (error) toast.error(t(`collections.errors.${error}`))
    return !error
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" className="gap-1" onClick={onBack}>
          <ArrowLeft className="size-4" />
          {t('collections.listBack')}
        </Button>
        {renaming !== null ? (
          <form
            className="flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault()
              if (fail(renameList(listId, renaming))) setRenaming(null)
            }}
          >
            <Input autoFocus value={renaming} onChange={(e) => setRenaming(e.target.value)} aria-label={t('collections.renameList')} className="h-8 w-44" />
            <Button type="submit" size="xs">
              {t('collections.save')}
            </Button>
            <Button type="button" variant="ghost" size="xs" onClick={() => setRenaming(null)}>
              {t('collections.cancel')}
            </Button>
          </form>
        ) : (
          <h3 className="t-section min-w-0 truncate">
            {list.name}
            <span className="ml-2 text-xs font-normal text-muted-foreground">{t('collections.listCount', { count: items.length })}</span>
          </h3>
        )}
        {!readonly && renaming === null && (
          <>
            <Button variant="ghost" size="icon-sm" aria-label={t('collections.renameList')} title={t('collections.renameList')} onClick={() => setRenaming(list.name)}>
              <Pencil className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-destructive"
              aria-label={t('collections.deleteList')}
              title={t('collections.deleteList')}
              onClick={async () => {
                const action = t('collections.deleteList')
                const description = t('collections.deleteListConfirm', { name: list.name }) + ' ' + t('collections.listCount', { count: items.length })
                if (!await confirmAction({ title: action, description, action })) return
                if (list !== useCollectionsStore.getState().doc.lists[listId]) return toast.info(t('actions.changed'))
                if (fail(deleteList(listId))) onBack()
              }}
            >
              <Trash2 className="size-4" />
            </Button>
          </>
        )}
        {!readonly && missingCount > 0 && cleanupAllowed && (
          <Button
            variant="outline"
            size="xs"
            className="ml-auto"
            onClick={async () => {
              // 范围是全部书单与标签，不只当前书单：确认前把将移除的条目列出来
              const { titles, tagOnly } = describeRemoval(doc, missing)
              const shown = titles.slice(0, CONFIRM_LIST_MAX).map((n) => `· ${n}`)
              const more = titles.length > CONFIRM_LIST_MAX ? [t('collections.cleanMore', { count: titles.length - CONFIRM_LIST_MAX })] : []
              const tags = tagOnly > 0 ? [t('collections.cleanTagOnly', { count: tagOnly })] : []
              const text = [t('collections.cleanMissingConfirm', { count: missingCount }), ...shown, ...more, ...tags].join('\n')
              const action = t('actions.clean')
              if (!await confirmAction({ title: action, description: text, action })) return
              if (doc !== useCollectionsStore.getState().doc) return toast.info(t('actions.changed'))
              fail(purgeBooks(missing))
            }}
          >
            {t('collections.cleanMissing', { count: missingCount })}
          </Button>
        )}
        {!readonly && missingCount > 0 && !cleanupAllowed && (
          <p className="t-note ml-auto text-muted-foreground">{t('collections.cleanNeedScan')}</p>
        )}
      </div>

      {items.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">{t('collections.listEmpty')}</p>
      ) : (
        <ol className="space-y-1">
          {items.map((it, i) => {
            const entry = shelfById.get(it.bookId)
            if (entry && visible && !visible.has(entry.path)) return null
            const gone = !entry && missing.has(it.bookId)
            return (
              <li
                key={it.bookId}
                draggable={!readonly}
                onDragStart={() => setDragId(it.bookId)}
                onDragOver={(e) => dragId && e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  if (dragId && dragId !== it.bookId) moveInList(listId, dragId, i)
                  setDragId(null)
                }}
                onDragEnd={() => setDragId(null)}
                className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border bg-background px-2 py-1.5"
              >
                <span className="w-6 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{i + 1}</span>
                <button
                  type="button"
                  disabled={!entry || disabled}
                  className="min-w-0 flex-1 truncate text-left text-sm hover:underline focus-visible:outline-2 focus-visible:outline-ring disabled:no-underline"
                  onClick={() => entry && onOpenBook(entry)}
                >
                  {entry?.title ?? it.title ?? it.bookId}
                </button>
                {gone && <StatusBadge tone="warning">{t('collections.missing')}</StatusBadge>}
                {entry && board && <div className="order-last w-full sm:order-none sm:w-auto">
                  <DashboardStatus row={board.rows.get(entry.path)!} board={board} />
                </div>}
                {!readonly && (
                  <div className="flex shrink-0 items-center">
                    <Button variant="ghost" size="icon-sm" disabled={i === 0} aria-label={`${t('collections.moveTop')}: ${it.title}`} title={t('collections.moveTop')} onClick={() => moveInList(listId, it.bookId, 0)}>
                      <ChevronsUp className="size-4" />
                    </Button>
                    <Button variant="ghost" size="icon-sm" disabled={i === 0} aria-label={`${t('collections.moveUp')}: ${it.title}`} title={t('collections.moveUp')} onClick={() => moveInList(listId, it.bookId, i - 1)}>
                      <ArrowUp className="size-4" />
                    </Button>
                    <Button variant="ghost" size="icon-sm" disabled={i === items.length - 1} aria-label={`${t('collections.moveDown')}: ${it.title}`} title={t('collections.moveDown')} onClick={() => moveInList(listId, it.bookId, i + 1)}>
                      <ArrowDown className="size-4" />
                    </Button>
                    <Button variant="ghost" size="icon-sm" aria-label={`${t('collections.remove')}: ${it.title}`} title={t('collections.remove')} onClick={() => removeListItem(listId, it.bookId)}>
                      <X className="size-4" />
                    </Button>
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}
