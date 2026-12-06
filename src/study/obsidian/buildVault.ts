/**
 * 结构化输入 → Obsidian 库文件清单 `{ path, text }[]`（纯函数；打包与下载在接线层）。
 *
 * 一书一个文件夹：书首页 `<书名>/<书名>.md`、`章节/NN <章名>.md`、`实体/<实体名>.md`。
 * 链接只追加、不改写正文：章节页末尾列「出场实体」，实体页列「出现章节」，书首页列全部章节。
 * 笔记不单独成文件：按章归位写进章节页的「笔记」，归不了位的进书首页「未归位的笔记」，不丢。
 */
import { entityKeyOf, mergeEntities } from './entities'
import { NameAllocator, sanitizeVaultName, wikilink } from './fileName'
import { frontmatter } from './frontmatter'
import { richToObsidian } from './richMarkdown'
import { DEFAULT_VAULT_LABELS, type VaultChapter, type VaultFile, type VaultInput, type VaultLabels, type VaultNote } from './types'

/** 章节目录与实体目录名（固定，不走 i18n：它们是库里的路径） */
export const CHAPTER_DIR = '章节'
export const ENTITY_DIR = '实体'

const hasBody = (c: VaultChapter): boolean => c.processed && !!c.summary?.trim()

/** 笔记 → callout：引文作正文，批注紧随其后，颜色（与「原文」）写在标题里 */
export function noteCallout(note: VaultNote, L: VaultLabels): string {
  const color = L.colors[Math.min(Math.max(note.color, 1), 4) - 1] ?? ''
  const title = [color, note.source ? L.sourceNote : ''].filter(Boolean).join(' · ')
  const quote = (text: string) => text.trim().split(/\r?\n/).map((l) => (l.trim() ? `> ${l}` : '>'))
  const lines = [`> [!quote]${title ? ` ${title}` : ''}`, ...quote(note.quote)]
  if (note.comment.trim()) lines.push('>', ...quote(note.comment))
  return lines.join('\n')
}

const section = (heading: string, body: string): string => (body.trim() ? `## ${heading}\n\n${body.trim()}\n` : '')

export function buildVault(input: VaultInput): VaultFile[] {
  const L = input.labels ?? DEFAULT_VAULT_LABELS
  const { book } = input
  const bookTitle = book.title.trim() || L.untitled
  const names = new NameAllocator()
  const root = names.take(sanitizeVaultName(bookTitle))
  const bookLink = wikilink(root)

  // 只导出有正文的章；序号宽度按导出章数定（≥100 章时三位）
  const chapters = book.chapters.filter(hasBody)
  const width = Math.max(2, String(chapters.length).length)
  const chapterNames = chapters.map((c, i) => names.take(`${String(i + 1).padStart(width, '0')} ${sanitizeVaultName(c.title.trim() || L.untitled)}`))
  const chapterLink = (i: number) => wikilink(chapterNames[i], chapters[i].title.trim() || L.untitled)

  const entities = mergeEntities(chapters.map((c) => c.entities), input.charts?.nodes)
  const entityNames = entities.map((e) => names.take(sanitizeVaultName(e.name)))
  const entityLink = (i: number) => wikilink(entityNames[i], entities[i].name)

  // 笔记按章节标题落到第一个同名的导出章；对不上的进未归位
  const notesByChapter = new Map<number, VaultNote[]>()
  const unplaced: VaultNote[] = []
  for (const note of input.notes) {
    if (!note.quote.trim()) continue
    const at = chapters.findIndex((c) => c.title.trim() === note.chapterTitle.trim())
    if (at < 0) unplaced.push(note)
    else notesByChapter.set(at, [...(notesByChapter.get(at) ?? []), note])
  }
  const callouts = (notes: readonly VaultNote[]) => notes.map((n) => noteCallout(n, L)).join('\n\n')
  const rich = (md: string) => richToObsidian(md, L).trim()

  const files: VaultFile[] = []
  const dir = (...parts: string[]) => [root, ...parts].join('/')

  // 书首页
  const home = [
    frontmatter([
      ['title', bookTitle],
      ['author', book.author?.trim()],
      ['source', book.source],
      ['model', book.model],
      ['processed_at', book.processedAt],
      ['chapters', chapters.length],
      ['exported_at', input.exportedAt],
      ['tags', ['juhua/book']],
    ]),
    `# ${bookTitle}\n`,
    book.author?.trim() ? `${L.author}：${book.author.trim()}\n` : '',
    section(L.overallSummary, rich(book.overallSummary ?? '')),
    section(L.connections, rich(book.connections ?? '')),
    section(L.toc, chapters.map((_, i) => `${i + 1}. ${chapterLink(i)}`).join('\n')),
    section(L.unplacedNotes, callouts(unplaced)),
  ]
  files.push({ path: `${dir(root)}.md`, text: home.filter(Boolean).join('\n') })

  // 章节页
  chapters.forEach((c, i) => {
    const title = c.title.trim() || L.untitled
    const present = new Set((c.entities ?? []).map((e) => entityKeyOf(e.name)))
    const appear = entities.flatMap((e, k) => (present.has(e.key) && e.chapters.includes(i) ? [`- ${entityLink(k)}`] : []))
    const text = [
      frontmatter([
        ['title', title],
        ['book', bookLink],
        ['chapter_index', i + 1],
        ['one_line', c.oneLine?.trim()],
        ['tags', ['juhua/chapter']],
      ]),
      `# ${title}\n`,
      `${rich(c.summary ?? '')}\n`,
      section(L.entitiesInChapter, appear.join('\n')),
      section(L.notes, callouts(notesByChapter.get(i) ?? [])),
    ]
    files.push({ path: dir(CHAPTER_DIR, `${chapterNames[i]}.md`), text: text.filter(Boolean).join('\n') })
  })

  // 实体页：只在图表里的实体没有「出现章节」小节
  entities.forEach((e, k) => {
    const text = [
      frontmatter([
        ['title', e.name],
        ['aliases', e.aliases],
        ['type', e.type],
        ['book', bookLink],
        ['tags', ['juhua/entity']],
      ]),
      `# ${e.name}\n`,
      e.description ? `${e.description}\n` : '',
      section(L.appearsIn, e.chapters.map((i) => `- ${chapterLink(i)}`).join('\n')),
    ]
    files.push({ path: dir(ENTITY_DIR, `${entityNames[k]}.md`), text: text.filter(Boolean).join('\n') })
  })

  return files.map((f) => ({ ...f, text: f.text.replace(/\n+$/, '') + '\n' }))
}
