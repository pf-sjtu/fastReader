import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, BookOpen, ClipboardCopy, Download, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { SectionHeading } from '@/components/ui/section-heading'
import { groupNotes, isSourceNote, notesToMarkdown, MAX_COMMENT } from '@/notes/notes'
import { useSourceNotes } from './useSourceNotes'
import type { TraceSourceProps } from '@/components/workspace/useSummaryTraceback'
import { createNoteResolver, type NoteResolver } from '@/notes/anchor'
import { noteSearchText } from '@/notes/noteText'
import { useNotesStore } from '@/notes/notesStore'
import { artifactTarget } from '@/services/artifacts'
import { offerUndo } from '@/lib/undo'
import { cn } from '@/lib/utils'

interface Props {
  bookTitle: string
  /** 需要 `summary`：用来判断每条划线在新正文里还能不能找到（找不到只标注，不删） */
  chapters: readonly { id: string; title: string; summary?: string }[]
  onJumpChapter: (chapterId: string) => void
  /** 原文能力（原文三态、章节映射、跳到原文位置）；没有时原文笔记按「原文未加载」列出 */
  trace?: TraceSourceProps
}

const BAR = ['border-l-primary', 'border-l-info', 'border-l-success', 'border-l-warning'] as const

/** 笔记页签：按章节顺序列出划线与批注，可编辑批注、跳回章节、导出 Markdown */
export function NotesPanel({ bookTitle, chapters, onJumpChapter, trace }: Props) {
  const { t } = useTranslation()
  const { notes, editingId, update, remove, setEditing, sync, bookKey } = useNotesStore()
  const deleteNote = (id: string) => {
    if (!bookKey || bookKey !== useNotesStore.getState().bookKey) return
    const target = artifactTarget()
    const deleted = remove(id)
    if (!deleted) return
    offerUndo(t('actions.noteDeleted', { text: (deleted.comment || deleted.quote).slice(0, 36) }), async () => {
      if (!await useNotesStore.getState().restoreDeleted(bookKey, deleted, target)) toast.info(t('actions.changed'))
    })
  }
  const src = useSourceNotes(notes, chapters, trace)
  const groups = useMemo(() => groupNotes(notes, chapters, src.sourceChapterIndex), [notes, chapters, src.sourceChapterIndex])

  // 每条笔记在当前正文里还能不能定位：章节找不到（游离）或引文消失都算「已失去定位」，
  // 这只是标注——笔记一定保留，绝不因为找不到就删。
  // 定位器按章建一次：几十条笔记 × 两万字正文，逐条重新折叠正文会明显卡住页签。
  const located = useMemo(() => {
    const map = new Map<string, boolean>()
    const resolvers = new Map<number, NoteResolver>()
    for (const g of groups) {
      if (!g.chapter) {
        for (const n of g.notes) if (!isSourceNote(n)) map.set(n.id, false)
        continue
      }
      let resolver = resolvers.get(g.chapter.index)
      if (!resolver) {
        // 与正文高亮同一口径：围栏代码块里的文字画不出来，这里也不能报「还在」
        resolver = createNoteResolver(noteSearchText(chapters[g.chapter.index]?.summary ?? ''))
        resolvers.set(g.chapter.index, resolver)
      }
      // 原文笔记不拿总结文本去解析：它们的状态由 useSourceNotes 单独给出
      for (const n of g.notes) if (!isSourceNote(n)) map.set(n.id, resolver.resolve(n) !== null)
    }
    return map
  }, [groups, chapters])

  const markdown = () => notesToMarkdown(bookTitle, groups, { orphan: t('notes.orphan'), untitled: t('notes.untitled'), source: t('notes.source.badge') })
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(markdown())
      toast.success(t('notes.copied'))
    } catch {
      toast.error(t('notes.copyFailed'))
    }
  }
  const download = () => {
    const url = URL.createObjectURL(new Blob([markdown()], { type: 'text/markdown;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `${(bookTitle || t('notes.untitled')).replace(/[\\/:*?"<>|]/g, '_')}-笔记.md`
    a.click()
    URL.revokeObjectURL(url)
  }
  const syncMessage = sync === 'newer' ? t('study.sync.newer')
    : sync === 'offline' ? t('study.sync.offline')
      : sync === 'pending' ? t('notes.syncPending') : null

  if (notes.length === 0) {
    return (
      <div className="space-y-1 py-10 text-center text-sm text-muted-foreground">
        <p>{t('notes.empty')}</p>
        <p className="t-caption">{t('notes.emptyHint')}</p>
        {syncMessage && <p className="t-caption" role="status">{syncMessage}</p>}
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {syncMessage && <p className="t-caption text-muted-foreground" role="status">{syncMessage}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="t-caption">{t('notes.count', { count: notes.length })}</span>
        <div className="flex gap-1.5">
          <Button size="sm" variant="outline" onClick={() => void copy()}>
            <ClipboardCopy className="size-3.5" />
            {t('notes.copyMd')}
          </Button>
          <Button size="sm" variant="outline" onClick={download}>
            <Download className="size-3.5" />
            {t('notes.downloadMd')}
          </Button>
        </div>
      </div>

      {groups.map((g) => (
        <section key={g.chapter?.id ?? 'orphan'} className="space-y-2">
          <SectionHeading
            role="label"
            title={
              g.chapter ? (
                <button type="button" className="text-left hover:underline" onClick={() => onJumpChapter(g.chapter!.id)}>
                  {g.chapter.title}
                </button>
              ) : (
                t('notes.orphan')
              )
            }
          />
          {g.notes.map((n) => (
            <article key={n.id} data-note-card={n.id} className={cn('space-y-1.5 rounded-md border border-l-4 bg-card p-2.5', BAR[n.color - 1])}>
              {isSourceNote(n) && (
                <p className="t-caption flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground">
                  <span className="rounded-md border px-1.5">{t('notes.source.badge')}</span>
                  {src.status.get(n.id) === 'loading' && <span>{t('notes.source.loading')}</span>}
                  {src.status.get(n.id) === 'unavailable' && <span>{t('notes.source.unavailable')}</span>}
                </p>
              )}
              {(located.get(n.id) === false || src.status.get(n.id) === 'lost') && (
                <p className="t-caption flex items-center gap-1 text-warning" title={t('notes.lostHint')}>
                  <AlertTriangle className="size-3.5 shrink-0" />
                  {t('notes.lost')}
                </p>
              )}
              <blockquote className="text-sm leading-relaxed">{n.quote}</blockquote>
              {editingId === n.id ? (
                <Textarea
                  autoFocus
                  rows={3}
                  maxLength={MAX_COMMENT}
                  defaultValue={n.comment}
                  aria-label={t('notes.commentPlaceholder')}
                  placeholder={t('notes.commentPlaceholder')}
                  onBlur={(e) => {
                    update(n.id, { comment: e.target.value })
                    setEditing(null)
                  }}
                />
              ) : (
                <button type="button" className="block w-full text-left text-sm text-muted-foreground hover:text-foreground" onClick={() => setEditing(n.id)}>
                  {n.comment || t('notes.addComment')}
                </button>
              )}
              <div className="flex items-center justify-end gap-1">
                {isSourceNote(n) && src.canJump && (
                  <Button size="xs" variant="ghost" onClick={() => src.jump(n)}>
                    <BookOpen className="size-3.5" />
                    {t('notes.source.jump')}
                  </Button>
                )}
                <Button size="icon-xs" variant="ghost" aria-label={t('notes.delete')} title={t('notes.delete')} onClick={() => deleteNote(n.id)}>
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            </article>
          ))}
        </section>
      ))}
    </div>
  )
}
