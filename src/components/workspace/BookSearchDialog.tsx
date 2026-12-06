import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { parseQuery } from '@/services/search/fold'
import { searchBook, SEARCH_SCOPES, type SearchHit, type SearchInput, type SearchOutput, type SearchScope } from '@/services/search/search'
import { makeSnippet } from '@/services/search/snippet'
import { SOURCE_REASON_KEYS, type SourceState } from '@/services/source/availability'
import type { BookTextIndexState } from '@/hooks/useBookTextIndex'
import type { Note } from '@/notes/notes'
import { useNotesStore } from '@/notes/notesStore'

export const SEARCH_DEBOUNCE_MS = 200

export interface BookSearchSeed {
  query: string
  /** 每次从命令面板进入递增：同一个词再搜一次也要触发 */
  nonce: number
}

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  seed: BookSearchSeed | null
  summaryChapters: SearchInput['summaryChapters']
  sourceState: SourceState | undefined
  sources: readonly { id: string; title: string; content: string }[] | null | undefined
  textIndex: BookTextIndexState | undefined
  onJump: (hit: SearchHit) => void
}

const ALL_ON: Record<SearchScope, boolean> = { source: true, summary: true, note: true }

function Snippet({ hit }: { hit: SearchHit }) {
  const s = useMemo(() => makeSnippet(hit.text, hit.ranges), [hit])
  return (
    <span className="line-clamp-2 break-words text-sm">
      {s.headCut && '…'}
      {s.parts.map((p, i) => (p.hit ? <mark key={i} className="rounded-md bg-warning-muted px-0.5 text-foreground">{p.text}</mark> : <span key={i}>{p.text}</span>))}
      {s.tailCut && '…'}
    </span>
  )
}

/** 书内搜索：原文 / 总结 / 笔记三类范围，按章分组，点命中项跳转。组件常驻，关闭再开时保留上次的查询与结果 */
export function BookSearchDialog({ open, onOpenChange, seed, summaryChapters, sourceState, sources, textIndex, onJump }: Props) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [scopes, setScopes] = useState(ALL_ON)
  const [ignorePunct, setIgnorePunct] = useState(false)
  const [output, setOutput] = useState<SearchOutput | null>(null)
  const [searchedQuery, setSearchedQuery] = useState('')

  const sourceReady = sourceState?.status === 'ready' && textIndex?.status.kind === 'ready' && !!sources?.length
  // 最新输入放进 ref：防抖回调与「重新搜索」都读最新值
  const live = useRef({ summaryChapters, sources, textIndex, sourceReady })
  live.current = { summaryChapters, sources, textIndex, sourceReady }

  const run = useCallback((q: string, sc: Record<SearchScope, boolean>, ignore: boolean) => {
    const cur = live.current
    setSearchedQuery(q)
    setOutput(
      searchBook({
        query: q,
        scopes: sc,
        ignorePunct: ignore,
        summaryChapters: cur.summaryChapters,
        sources: cur.sourceReady && cur.sources ? { chapters: cur.sources, index: cur.textIndex?.index } : null,
        notes: useNotesStore.getState().notes as Note[],
      })
    )
  }, [])

  // 200ms 防抖：新输入到来时撤销上一个定时器 = 丢弃旧搜索
  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => run(query, scopes, ignorePunct), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [open, query, scopes, ignorePunct, run])

  // 从命令面板带词进入：立即搜，不等防抖
  const lastSeed = useRef(0)
  useEffect(() => {
    if (!seed || seed.nonce === lastSeed.current) return
    lastSeed.current = seed.nonce
    setQuery(seed.query)
    run(seed.query, scopes, ignorePunct)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed, run])

  const parsed = useMemo(() => parseQuery(query, ignorePunct), [query, ignorePunct])
  const tooShort = query.trim().length > 0 && !parsed.valid

  /* 原文为何没参与：加载中 / 不可用及原因 / 索引构建进度 */
  const sourceNote = (() => {
    if (!scopes.source || sourceReady) return null
    if (sourceState?.status === 'unavailable') return t('search.source.unavailable', { reason: t(SOURCE_REASON_KEYS[sourceState.reason]) })
    const st = textIndex?.status
    if (sourceState?.status === 'ready' && st?.kind === 'building') return t('search.source.building', { done: st.done, total: st.total })
    return t('search.source.loading')
  })()
  const canRerun = scopes.source && sourceReady && !!output && !output.tooShort && !output.sourceSearched

  const toggle = (s: SearchScope) => setScopes((p) => ({ ...p, [s]: !p[s] }))
  const jump = (hit: SearchHit) => {
    onOpenChange(false)
    // 等对话框关闭、焦点归还后再跳（与命令面板同做法）
    window.setTimeout(() => onJump(hit), 0)
  }
  const showEmpty = !!output && !output.tooShort && output.scopes.every((s) => s.total === 0)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="top-[10%] max-w-2xl translate-y-0 gap-2 p-3">
        <DialogHeader>
          <DialogTitle>{t('search.title')}</DialogTitle>
          <DialogDescription>{t('search.description')}</DialogDescription>
        </DialogHeader>
        <Input autoFocus value={query} placeholder={t('search.placeholder')} onChange={(e) => setQuery(e.target.value)} aria-label={t('search.title')} />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          {SEARCH_SCOPES.map((s) => {
            const count = output?.scopes.find((r) => r.scope === s)?.total
            return (
              <Label key={s} className="gap-1.5 font-normal">
                <Checkbox checked={scopes[s]} onCheckedChange={() => toggle(s)} />
                {t(`search.scope.${s}`)}
                {count !== undefined && searchedQuery === query && <span className="text-muted-foreground">{count}</span>}
              </Label>
            )
          })}
          <Label className="gap-1.5 font-normal">
            <Checkbox checked={ignorePunct} onCheckedChange={(v) => setIgnorePunct(v === true)} />
            {t('search.ignorePunct')}
          </Label>
        </div>
        {sourceNote && <p className="t-note text-warning" role="status">{sourceNote}</p>}
        {canRerun && (
          <p className="t-note flex flex-wrap items-center gap-2 text-info" role="status">
            {t('search.source.ready')}
            <Button size="xs" variant="outline" onClick={() => run(query, scopes, ignorePunct)}>{t('search.source.rerun')}</Button>
          </p>
        )}
        <div className="max-h-[55vh] min-w-0 space-y-3 overflow-y-auto" data-testid="search-results">
          {tooShort && <p className="t-note text-muted-foreground">{t('search.tooShort')}</p>}
          {!query.trim() && <p className="t-note text-muted-foreground">{t('search.idle')}</p>}
          {showEmpty && !tooShort && <p className="t-note text-muted-foreground">{t('search.empty', { query: searchedQuery })}</p>}
          {!tooShort &&
            output?.scopes
              .filter((r) => r.total > 0)
              .map((r) => (
                <section key={r.scope} className="space-y-1.5">
                  <h3 className="t-label">
                    {t(`search.scope.${r.scope}`)} <span className="text-muted-foreground">{r.total}</span>
                  </h3>
                  {r.groups.map((g) => (
                    <div key={g.chapterId || 'orphan'} className="space-y-0.5">
                      <p className="t-caption flex items-baseline justify-between gap-2 text-muted-foreground">
                        <span className="min-w-0 break-words">{g.chapterId ? g.title : t('search.orphan')}</span>
                        <span className="shrink-0">{t('search.chapterCount', { count: g.count })}</span>
                      </p>
                      {g.hits.map((h) => (
                        <button
                          key={h.key}
                          type="button"
                          onClick={() => jump(h)}
                          className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                        >
                          <Snippet hit={h} />
                        </button>
                      ))}
                    </div>
                  ))}
                  {r.total > r.shown && <p className="t-note text-muted-foreground">{t('search.more', { count: r.total - r.shown })}</p>}
                </section>
              ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
