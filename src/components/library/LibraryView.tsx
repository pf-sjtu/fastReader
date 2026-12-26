import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Download, Loader2, RefreshCw, Search, Shuffle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SectionHeading } from '@/components/ui/section-heading'
import { cn } from '@/lib/utils'
import { useConfigStore } from '@/stores/configStore'
import { listEntries, recentlyRead } from '@/services/library/libraryIndex'
import { groupEntries, limitGroups, recommendBooks } from '@/services/library/libraryOrganize'
import { EmptyState } from '@/components/ui/empty-state'
import { useLibraryBrowsing } from './useLibraryBrowsing'
import { openSettings } from '@/stores/openSettings'
import { confirmAction } from '@/lib/confirmAction'
import { buildShelf, categoryCounts, virtualEntries } from '@/services/library/cloudCatalog'
import { ENTRY_GRACE_MS, useLibraryStore } from '@/services/library/libraryStore'
import type { LibraryEntry } from '@/services/library/types'
import { isFillable } from '@/services/library/libraryFill'
import { formatFileSize } from '@/utils/file'
import { useGridColumns } from './useGridColumns'
import { BookCard } from './BookCard'
import { BookDetailDialog } from './BookInfo'
import { LibraryToolbar } from './LibraryToolbar'
import { MissingBookDialog, OrphanNotice } from './MissingBookDialogs'
import { groupLabel, reasonLabel } from './labels'
import { Hint } from '@/components/ui/hint'
import { bookIdOfEntry } from '@/services/library/bookId'
import { tagCounts, tagsOfBook } from '@/services/library/collections'
import { shelfBookIds } from '@/services/library/collectionsSafety'
import { useCollectionsStore } from '@/stores/collections'
import { CollectionsBar } from './CollectionsBar'
import { ListView } from './ListView'
import { ReviewDueBar } from './ReviewDueBar'
import { CrossBookPanel, type OpenIndexedBook } from './CrossBookPanel'
import { useDashboard } from './useDashboard'
import { DashboardNotices, DashboardStatus } from './DashboardStatus'
import { DashboardSelection } from './DashboardSelection'
import { groupKeyOf } from '@/services/library/libraryOrganize'

interface LibraryViewProps {
  onOpenBook: (entry: LibraryEntry, opts?: { readOnly?: boolean }) => void
  onOpenIndexedBook?: OpenIndexedBook
  /** 正在打开的书（下载/解析中），卡片上显示转圈并禁用重复点击 */
  openingPath?: string | null
}

/** 紧凑封面墙：一行多放几本（手机 4 / 平板 6 / 桌面 8），首屏只当「随机推荐」看，不是全量目录 */
const GRID = 'grid grid-cols-4 gap-2 sm:grid-cols-6 lg:grid-cols-8'
/** 推荐固定 2 整行（数量 = 列数 × 2，随断点变化），少渲染就少请求封面，也少打扰上游 */
const RECOMMEND_ROWS = 2
/** 补全元数据要下载的总量超过它就先确认（约 200MB） */
const FILL_CONFIRM_BYTES = 200 * 1024 * 1024
/** 「找不到」的书超过这个数、且占云端书目一半以上，就不提供整批删除（多半是目录配错） */
const MASS_ORPHAN_MIN = 20

export function LibraryView({ onOpenBook, onOpenIndexedBook, openingPath = null }: LibraryViewProps) {
  const { t } = useTranslation()
  const { index, catalog, catalogLoaded, catalogFailed, mirrorLoading, mirrorFailed, refreshing, fresh, scannedAt, error, unavailable, refresh, loadCatalog, loadMirror, fillProgress, fillMetadata, cancelFill } =
    useLibraryStore()
  const davEnabled = useConfigStore((s) => s.webdavConfig.enabled)
  const local = useRef<HTMLInputElement>(null)
  const [info, setInfo] = useState<LibraryEntry | null>(null)
  // 推荐：种子决定结果；"换一批"换种子并避开上一批。初始种子取当前时间，每次进入书架都是新的一批
  const cols = useGridColumns()
  const recommendCount = cols * RECOMMEND_ROWS
  const [seed, setSeed] = useState(() => Date.now() % 1_000_000)
  const [prevBatch, setPrevBatch] = useState<string[]>([])
  const shelf = useMemo(() => buildShelf(index, catalog), [index, catalog])
  const shelfEntries = useMemo(() => Object.values(shelf.entries), [shelf])
  const board = useDashboard(shelfEntries, fresh && !error)
  const { scope, rows } = board

  // 进入书库只读「云端书目」和「本地镜像」，都不碰 WebDAV：书架立刻可用，
  // 直到用户真正点开一本书（或手动刷新）才去连 WebDAV。
  useEffect(() => {
    void loadCatalog()
    void loadMirror()
  }, [loadCatalog, loadMirror, davEnabled, scope])

  // 书架 = WebDAV 书库索引 ∪ 云端书目（云端有而 WebDAV 暂无记录的书是「虚拟条目」）
  const processedSummaries = useMemo(() => Object.values(index.entries).flatMap((entry) =>
    entry.status !== 'unprocessed' && entry.summaryFile ? [entry.summaryFile] : []), [index])
  // 用户标签与书单（共享状态分区 collections）：按云端书目 id 指书，虚拟条目一视同仁
  const collections = useCollectionsStore((s) => s.doc)
  const { query, setQuery, filter, setFilter, stage, sync, setStage, setSync, sort, setSort, group, setGroup, category, setCategory,
    tag, setTag, listId, setListId, expanded, setExpanded, shownCount, showMore, clear, sectionRef } =
    useLibraryBrowsing(collections, catalogLoaded && !mirrorLoading)
  const shelfById = useMemo(() => new Map(Object.values(shelf.entries).map((e) => [bookIdOfEntry(e), e])), [shelf])
  const tagList = useMemo(() => tagCounts(collections, new Set(shelfById.keys())).filter((x) => x.count > 0), [collections, shelfById])
  // 选中的标签被删（同步下来）后自动退出筛选，别让用户对着一个不存在的标签看空书架
  const activeTag = tag && collections.tags[tag] ? tag : null
  const tagIdsOf = useMemo(() => (e: LibraryEntry) => tagsOfBook(collections, bookIdOfEntry(e)).map((x) => x.id), [collections])
  const inTag = useMemo(() => (activeTag ? (e: LibraryEntry) => tagIdsOf(e).includes(activeTag) : null), [activeTag, tagIdsOf])
  const catalogReady = catalogLoaded && Object.keys(catalog).length > 0
  // 失效判定用「所有认得出的 id」：catalogId 与按路径算的 id 只要任一对上就算在书架上（id 会随模糊匹配漂移）
  const shelfIds = useMemo(() => shelfBookIds(Object.values(shelf.entries)), [shelf])
  // 执行清理还要求 WebDAV 书库本轮扫描成功且扫到了真实条目：只有云端书目时书架不全，不能据此删用户的标签
  const cleanupAllowed = catalogReady && fresh && !refreshing && Object.values(index.entries).some((e) => !e.virtual)
  const allEntries = useMemo(() => listEntries(shelf, { query, sort, category, inTag }).filter(e => {
    const row = rows.get(e.path)!
    if (filter === 'done' && row.stage !== 'done') return false
    if (filter === 'todo' && !['unprocessed', 'partial', 'failed'].includes(row.stage)) return false
    return (stage === 'all' || row.stage === stage) && (sync === 'all' || row.sync === sync)
  }), [shelf, query, filter, sort, category, inTag, stage, sync, rows])
  const categories = useMemo(() => categoryCounts(Object.values(shelf.entries)), [shelf])
  const browsing = !query && filter === 'all' && stage === 'all' && sync === 'all' && !category && !activeTag
  // 「最近阅读」一行：读过的书（含读完的）按最后阅读时间降序，始终在书架最上面（搜索 / 筛选 / 分类时隐藏）
  const recent = useMemo(() => (browsing ? recentlyRead(shelf, cols) : []), [shelf, browsing, cols])
  const total = Object.keys(shelf.entries).length
  const recs = useMemo(
    () => (browsing && total >= 3 ? recommendBooks(shelf, { seed, count: recommendCount, exclude: prevBatch, omit: recent.map((e) => e.path) }) : []),
    [shelf, browsing, total, seed, prevBatch, recent, recommendCount]
  )
  // 「最近阅读 / 推荐」已经展示的书不在下面的全量网格里再出现一遍（同一屏相邻重复）；
  // 分组/排序模式下网格本身就是主视图，不排除
  const entries = useMemo(() => {
    if (!browsing || group !== 'none') return allEntries
    const featured = new Set([...recent.map((e) => e.path), ...recs.map((r) => r.entry.path)])
    return featured.size ? allEntries.filter((e) => !featured.has(e.path)) : allEntries
  }, [allEntries, browsing, group, recent, recs])
  // 默认浏览态（有「最近阅读 / 推荐」、最近排序、不分组）下，其余书籍收起：首屏只放几行，按需展开
  const collapsed = browsing && group === 'none' && sort === 'recent' && !expanded && recent.length + recs.length > 0
  const groups = useMemo(() => groupEntries(entries, group, tagIdsOf, e => {
    const status = rows.get(e.path)!.stage
    return status === e.status ? groupKeyOf(e, 'status') : status
  }), [entries, group, tagIdsOf, rows])
  const pagedGroups = useMemo(() => limitGroups(groups, shownCount), [groups, shownCount])
  const visible = new Set(listId ? allEntries.filter(e => {
    const id = bookIdOfEntry(e)
    return collections.lists[listId]?.items[id] && shelfById.get(id)?.path === e.path
  }).map(e => e.path) : [
    ...recent.map(e => e.path), ...recs.map(r => r.entry.path),
    ...collapsed ? [] : pagedGroups.flatMap(g => g.entries.map(e => e.path)),
  ])
  const hiddenCount = entries.length - pagedGroups.reduce((n, g) => n + g.entries.length, 0)
  const staleEntries = useMemo(() => Object.values(shelf.entries).filter((e) => e.stale && !e.virtual && isFillable(e.path)), [shelf])
  const staleCount = staleEntries.length
  // 补全要把整本书下载下来：先告诉用户总量（646 本约几个 GB），超过阈值再确认一次
  const staleBytes = useMemo(() => staleEntries.reduce((n, e) => n + (e.size || 0), 0), [staleEntries])
  const sizeText = formatFileSize(staleBytes)
  const startFill = async () => {
    if (staleBytes >= FILL_CONFIRM_BYTES && !await confirmAction({
      title: t('library.fill.button', { count: staleCount }),
      description: t('library.fill.confirm', { count: staleCount, size: sizeText }),
      action: '下载并补全', destructive: false,
    })) return
    void fillMetadata()
  }
  // 云端有、WebDAV 没有的书：只有「本次会话成功扫描过、且确实扫到了书」才可信（目录配错时扫到 0 本，不能据此断定书被删了）
  const orphans = useMemo(() => {
    if (!fresh || refreshing || !Object.values(index.entries).some((e) => !e.virtual)) return []
    // 比这次扫描还新的云端条目（别的设备刚上传的）扫描可能没看到，不能算「找不到」
    const list = virtualEntries(shelf).filter((e) => e.updatedAt <= scannedAt - ENTRY_GRACE_MS)
    // 一半以上的书都「找不到」，更可能是目录配错 / 换了书库而不是真被删了：不提供「全部删除」，
    // 真被删的书仍会在点开时经 existsStatus 确认后单本询问
    return list.length > MASS_ORPHAN_MIN && list.length > Object.keys(catalog).length / 2 ? [] : list
  }, [fresh, refreshing, scannedAt, index, shelf, catalog])

  // 没有 WebDAV、也没有云端书目 → 没什么可显示的，整块不渲染（和以前 WebDAV 未启用时一致）
  if (unavailable && catalogLoaded && total === 0 && !onOpenIndexedBook) return null

  const card = (e: LibraryEntry, caption?: string) => (
    <div key={e.path} className="min-w-0">
    <BookCard
      entry={rows.get(e.path)?.stage === e.status ? e : { ...e, status: 'unprocessed' }}
      opening={openingPath === e.path}
      disabled={openingPath === e.path}
      onOpen={() => onOpenBook(e)}
      onInfo={() => setInfo(e)}
      caption={caption}
      showSize={sort === 'size'}
      compact
    />
    <DashboardStatus row={rows.get(e.path)!} board={board} />
    </div>
  )
  const shuffle = () => {
    setPrevBatch(recs.map((r) => r.entry.path))
    setSeed((s) => s + 1)
  }

  return (
    <section ref={sectionRef} aria-label={t('library.title')} className="space-y-3 rounded-lg border bg-card p-3 sm:p-4">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="t-title mr-auto">
          {t('library.title')}
          {total > 0 && <span className="ml-2 text-xs font-normal text-muted-foreground">{total}</span>}
        </h2>
        {onOpenIndexedBook && <CrossBookPanel processed={processedSummaries} shelf={shelfEntries} onOpenBook={onOpenIndexedBook} disabled={!!openingPath} />}
        {/* 补全书籍信息：要下载整本书，由用户触发，且可取消 */}
        {fillProgress ? (
          <span className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
            <Loader2 className="size-3.5 animate-spin" />
            {t('library.fill.running', { done: fillProgress.done, total: fillProgress.total })}
            <Button variant="ghost" size="sm" className="px-2 text-xs" onClick={cancelFill}>
              {t('library.fill.cancel')}
            </Button>
          </span>
        ) : (
          staleCount > 0 && (
            <Button
              variant="outline"
              size="default"
              className="gap-1 text-xs"
              onClick={startFill}
              title={t('library.fill.hintSize', { count: staleCount, size: sizeText })}
              aria-label={t('library.fill.button', { count: staleCount })}
            >
              <Download className="size-3.5" />
              <span className="hidden sm:inline">{t('library.fill.button', { count: staleCount })}</span>
              <span className="sm:hidden">{staleCount}</span>
            </Button>
          )
        )}
        {davEnabled && (
          <Button
            variant="ghost"
            size="icon"
            onClick={() => void refresh()}
            disabled={refreshing}
            aria-label={t('library.refresh')}
            title={t('library.refresh')}
          >
            <RefreshCw className={cn('size-4', refreshing && 'animate-spin')} />
          </Button>
        )}
        {total > 0 && (
          <div className="relative order-last w-full sm:order-none sm:w-56">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('library.search')} className="h-9 pl-8" />
          </div>
        )}
      </header>

      {/* 安静的一行：说清楚数据从哪来、WebDAV 什么时候才会被访问 */}
      {total > 0 && davEnabled && (error || !fresh) && (
        <Hint tone="neutral" className="text-xs">
          {t('library.sync.cached')}
          {error ? `（${error}）` : ''}
        </Hint>
      )}

      <OrphanNotice orphans={orphans} />
      <DashboardNotices board={board} />

      {total > 0 && (
        <LibraryToolbar
          stage={stage} sync={sync} setStage={setStage} setSync={setSync}
          filter={filter}
          onFilter={setFilter}
          sort={sort}
          onSort={setSort}
          group={group}
          onGroup={setGroup}
          category={category}
          onCategory={setCategory}
          categories={categories}
        />
      )}

      {total > 0 && <CollectionsBar doc={collections} tags={tagList} tag={activeTag} onTag={setTag} listId={listId} onList={setListId} />}
      {board.count > 0 && <DashboardSelection board={board} visible={visible} />}

      {listId ? (
        <ListView board={board} visible={visible} listId={listId} shelfById={shelfById} shelfIds={shelfIds} catalogReady={catalogReady} cleanupAllowed={cleanupAllowed} onBack={() => setListId(null)} onOpenBook={onOpenBook} disabled={!!openingPath} />
      ) : (
      <>
      {browsing && <ReviewDueBar index={shelf} onOpenBook={onOpenBook} disabled={!!openingPath} />}
      {recent.length > 0 && (
        <div className="space-y-1.5" aria-label={t('library.recentRead')}>
          <SectionHeading role="label" title={t('library.recentRead')} />
          <div className={GRID}>{recent.map((e) => card(e))}</div>
        </div>
      )}

      {recs.length > 0 && (
        <div className="space-y-1.5" aria-label={t('library.recommend.title')}>
          <SectionHeading
            role="label"
            title={t('library.recommend.title')}
            action={
              <Button variant="ghost" size="xs" onClick={shuffle}>
                <Shuffle className="size-3.5" />
                {t('library.recommend.shuffle')}
              </Button>
            }
          />
          <div className={GRID}>{recs.map((r) => card(r.entry, reasonLabel(t, r.reason)))}</div>
        </div>
      )}

      {collapsed ? (
        entries.length > 0 && (
          <div className="flex justify-center pt-1">
            <Button variant="outline" size="sm" onClick={() => setExpanded(true)}>
              {t('library.browseRest', { count: entries.length })}
            </Button>
          </div>
        )
      ) : allEntries.length > 0 ? (
        <>
          {expanded && browsing && group === 'none' && sort === 'recent' && (
            <div className="flex justify-end">
              <Button variant="ghost" size="xs" onClick={() => setExpanded(false)}>
                {t('library.collapseRest')}
              </Button>
            </div>
          )}
          {pagedGroups.map((g) => (
            <div key={g.key} className="space-y-1.5">
              {/* 上面有「最近阅读 / 推荐」时，全量网格也要有自己的标题，否则读起来是同一排 */}
              {group === 'none' && browsing && (recent.length > 0 || recs.length > 0) && (
                <SectionHeading role="label" bordered title={t('library.all')} hint={g.total} />
              )}
              {group !== 'none' && (
                <SectionHeading
                  role="label"
                  bordered
                  title={g.key.startsWith('u:') ? (collections.tags[g.key.slice(2)]?.name ?? '') : groupLabel(t, g.key, group)}
                  hint={g.total}
                />
              )}
              <div className={GRID}>{g.entries.map((e) => card(e))}</div>
            </div>
          ))}
          {hiddenCount > 0 && (
            <div className="flex justify-center pt-1">
              <Button variant="outline" size="sm" onClick={showMore}>
                {t('library.showMore', { count: hiddenCount })}
              </Button>
            </div>
          )}
        </>
      ) : total > 0 ? (
        <EmptyState title={t('library.noMatch')} actionLabel="清除筛选" onAction={clear} />
      ) : !catalogLoaded || refreshing || mirrorLoading ? (
        <p role="status" className="py-6 text-center text-muted-foreground">{t('library.loading')}</p>
      ) : error || catalogFailed || mirrorFailed ? (
        <EmptyState title={error ? t('library.scanFailed', { error }) : '书库读取失败'}
          actionLabel={t('library.retry')} onAction={() => {
            if (error) void refresh()
            else { void loadCatalog(); void loadMirror() }
          }} />
      ) : (
        <>
          <EmptyState title={t('library.empty')} actionLabel="选择本地文件" onAction={() => local.current?.click()} />
          <input ref={local} type="file" hidden accept=".epub,.pdf,.txt,.md,.markdown" onChange={event => {
            const file = event.target.files?.[0]
            if (file) window.dispatchEvent(new CustomEvent('juhua:pick-local', { detail: file }))
            event.target.value = ''
          }} />
          <div className="flex justify-center">
            <Button variant="ghost" size="sm" onClick={() => openSettings('webdav')}>检查 WebDAV 设置</Button>
          </div>
        </>
      )}
      </>
      )}

      <BookDetailDialog
        entry={info}
        onClose={() => setInfo(null)}
        onOpen={onOpenBook}
        onPickCategory={(name) => {
          setCategory(name)
          setQuery('')
          setFilter('all')
        }}
        disabled={!!openingPath}
      />
      <MissingBookDialog />
    </section>
  )
}
