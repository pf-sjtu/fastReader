/**
 * 点击链接后的解析：读脚注内容、判定书内链接落在哪个已提取原文章并构造「跳到原文位置」的定位符。
 * 书的读取通过 `LinkAccess` 注入（EpubProcessor 提供），本文件不依赖 epubjs，可直接用假文档测试。
 */
import { findAnchor } from './sectionSlice'
import { classifyLink, type BookLink } from './bookLinks'
import {
  compareAnchors,
  locateChapter,
  readFootnote,
  textAfterAnchor,
  type ChapterRange,
  type FootnoteContent,
  type PlanPart,
} from './bookTarget'
import { makeLocator, type SourceLocator } from '@/services/source/locator'

export interface LinkAccess {
  /** 规范化文件路径 → spine 下标，找不到 -1 */
  indexOf(file: string): number
  loadDoc(index: number): Promise<Document | null>
  /** 与提取、阅读面板共用的区间计划；起始 href 不在 spine 里时 null */
  plan(chapter: ChapterLike): PlanPart[] | null
}

export interface ChapterLike {
  id: string
  content: string
  href?: string
  endSpineIndex?: number
  endAnchor?: string
}

export type TargetResult =
  | { status: 'ok'; index: number; doc: Document; el: Element | null }
  /** 链接指向的文件不在本书里，或读不出来 */
  | { status: 'nofile' }

export async function openTarget(access: LinkAccess, link: BookLink): Promise<TargetResult> {
  if (link.kind !== 'internal' || !link.file) return { status: 'nofile' }
  const index = access.indexOf(link.file)
  if (index < 0) return { status: 'nofile' }
  const doc = await access.loadDoc(index)
  if (!doc) return { status: 'nofile' }
  return { status: 'ok', index, doc, el: link.anchor ? findAnchor(doc, link.anchor) : null }
}

export type LinkAction =
  | { type: 'footnote'; content: FootnoteContent | null }
  | { type: 'jump'; locator: SourceLocator }
  | { type: 'notInBook' }
  | { type: 'unextracted' }

/** 链接是脚注：读内容（找不到锚点为 null，浮层说明「找不到这条脚注的内容」） */
async function footnoteAction(target: Extract<TargetResult, { status: 'ok' }>, link: BookLink): Promise<LinkAction> {
  return { type: 'footnote', content: readFootnote(target.doc, link.anchor, link.file!) }
}

/** 书内跳转：目标落在哪个已提取原文章，及原文章里的定位符 */
export async function resolveJump(
  access: LinkAccess,
  link: BookLink,
  target: Extract<TargetResult, { status: 'ok' }>,
  chapters: readonly ChapterLike[]
): Promise<LinkAction> {
  // 带锚点却找不到：说明链接坏了，不退化成「跳到文件开头」
  if (link.anchor && !target.el) return { type: 'notInBook' }
  const ranges: ChapterRange[] = []
  for (const c of chapters) {
    const parts = access.plan(c)
    if (parts) ranges.push({ id: c.id, parts })
  }
  const id = locateChapter(ranges, { index: target.index, anchor: link.anchor }, (a, b) => compareAnchors(target.doc, a, b))
  const chapter = id ? chapters.find((c) => c.id === id) : undefined
  if (!chapter) return { type: 'unextracted' }
  const quote = textAfterAnchor(target.doc, link.anchor)
  // 引文在章内找不到时退化成只定位到章（由「跳到原文位置」提示），不猜一个相似段落
  const locator =
    (quote && makeLocator(chapter.id, chapter.content, quote)) ||
    ({ chapter: chapter.id, block: 0, quote: '', prefix: '', suffix: '' } satisfies SourceLocator)
  return { type: 'jump', locator }
}

/** 点击一个书内链接：判定脚注 / 跳转并给出结果 */
export async function resolveInternal(
  access: LinkAccess,
  link: BookLink,
  chapters: readonly ChapterLike[]
): Promise<LinkAction> {
  const target = await openTarget(access, link)
  if (target.status === 'nofile') return { type: 'notInBook' }
  if (classifyLink(link, target.el) === 'footnote') return footnoteAction(target, link)
  return resolveJump(access, link, target, chapters)
}

/** 浮层里的「跳到该处」：不再判脚注，直接按书内跳转处理 */
export async function resolveGoTo(
  access: LinkAccess,
  link: BookLink,
  chapters: readonly ChapterLike[]
): Promise<LinkAction> {
  const target = await openTarget(access, link)
  if (target.status === 'nofile') return { type: 'notInBook' }
  return resolveJump(access, link, target, chapters)
}
