import { z } from 'zod'
import { MAX_COMMENT, MAX_QUOTE } from '@/notes/notes'
import { emptyCollections, MAX_LIST_ITEMS, MAX_LISTS, MAX_TAGS, type CollectionsDoc } from '../library/collections'
import { sha256Hex } from '../pipeline/cacheKeys'
import { readReviewData, type ReviewCard } from '@/study/review/data'

const id = z.string().min(1).refine(key => !Object.hasOwn(Object.prototype, key) && key !== 'prototype')
const clock = z.number().int().nonnegative()
const note = z.object({
  id, chapterId: z.string(), chapterIndex: z.number().int(), chapterTitle: z.string(),
  quote: z.string().min(1).max(MAX_QUOTE), prefix: z.string().max(24), suffix: z.string().max(24),
  comment: z.string().max(MAX_COMMENT), color: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  createdAt: clock, updatedAt: clock, deleted: z.boolean().optional(), surface: z.literal('source').optional(),
  block: clock.optional(),
})

// 复习源允许新字段，本地备份只显式取可移植字段。
const card = z.custom<ReviewCard>(value => !!readReviewData({ cards: [value] })).transform(
  ({ id, front, back, box, due, reviews, lapses, sourceStale, updatedAt, deleted }): ReviewCard =>
    ({ id, front, back, box, due, reviews, lapses, sourceStale, updatedAt, ...(deleted ? { deleted } : {}) }),
)
const question = z.object({
  id, type: z.enum(['choice', 'short']), question: z.string().min(1),
  options: z.array(z.string()).min(2).max(6).optional(), answerIndex: clock.optional(), answer: z.string().optional(),
  explanation: z.string(), chapterId: z.string().nullable(), chapterTitle: z.string(),
}).refine(q => q.type === 'short' ? !!q.answer : q.answerIndex !== undefined && q.answerIndex < (q.options?.length ?? 0))
const study = z.object({
  key: z.string().regex(/^study2?:[a-zA-Z0-9]+$/), bookKey: id.optional(), quizFp: z.string().min(1),
  quiz: z.object({ version: z.literal(1), questions: z.array(question).min(1) }),
  answers: z.record(id, z.object({ picked: clock.nullable(), correct: z.boolean() })),
  updatedAt: clock.optional(), quizUpdatedAt: clock.optional(),
}).refine(({ quiz, answers }) => {
  const ids = new Set(quiz.questions.map(q => q.id))
  return ids.size === quiz.questions.length && Object.keys(answers).every(key => ids.has(key))
})

const tag = z.object({ name: z.string().min(1).refine(s => [...s].length <= 40), createdAt: clock })
const size = (obj: object) => Object.keys(obj).length
export const collectionsSchema = z.object({
  version: z.literal(1),
  tags: z.record(id, tag).refine(v => size(v) <= MAX_TAGS),
  bookTags: z.record(id, z.record(id, z.literal(1))),
  lists: z.record(id, tag.extend({
    items: z.record(id, z.object({ pos: z.number(), title: z.string().max(200) })).refine(v => size(v) <= MAX_LIST_ITEMS),
  })).refine(v => size(v) <= MAX_LISTS),
  deleted: z.record(id, clock).optional(),
}).refine(doc => Object.values(doc.bookTags).every(tags => Object.keys(tags).every(key => Object.hasOwn(doc.tags, key))))
export const parts = ['notes', 'review', 'study', 'collections'] as const
export type Part = typeof parts[number]
export const labels = { notes: '笔记', review: '复习', study: '自测与答题', collections: '标签与书单' }
export const schemas = {
  notes: z.array(z.object({ bookKey: id, note })),
  review: z.array(z.object({ bookKey: id, card })),
  study: z.array(study),
  collections: collectionsSchema,
}
export type Backup = {
  notes: z.infer<typeof schemas.notes>
  review: z.infer<typeof schemas.review>
  study: z.infer<typeof schemas.study>
  collections: CollectionsDoc
}
export function emptyBackup(): Backup {
  return { notes: [], review: [], study: [], collections: emptyCollections() }
}

function checked(raw: unknown): Backup {
  const data = z.object(schemas).parse(raw)
  for (const keys of [
    data.notes.map(v => JSON.stringify([v.bookKey, v.note.id])),
    data.review.map(v => JSON.stringify([v.bookKey, v.card.id])),
    data.study.map(v => v.key),
  ]) if (new Set(keys).size !== keys.length) throw new Error('备份存在重复条目')
  return data
}

function count(data: Backup, part: Part) {
  if (part === 'collections') return size(data.collections.tags) + size(data.collections.lists)
  return data[part].length
}

export async function encodeBackup(input: Backup) {
  const data = checked(input)
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  const sections = {} as Record<Part, { count: number; sha256: string }>
  for (const part of parts) {
    const json = JSON.stringify(data[part])
    zip.file(part + '.json', json)
    sections[part] = { count: count(data, part), sha256: await sha256Hex(json) }
  }
  const manifest = { version: 1, exportedAt: new Date().toISOString(), sections }
  zip.file('manifest.json', JSON.stringify(manifest))
  return { bytes: await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' }), manifest }
}

export async function decodeBackup(bytes: ArrayBuffer): Promise<Backup> {
  const { default: JSZip } = await import('jszip')
  const zip = await JSZip.loadAsync(bytes)
  const read = async (name: string) => {
    const entry = zip.file(name + '.json')
    if (!entry) throw new Error('备份缺少分区')
    return entry.async('string')
  }
  const manifest = JSON.parse(await read('manifest'))
  if (manifest.version !== 1) throw new Error('不支持此备份格式版本')
  if (!z.iso.datetime().safeParse(manifest.exportedAt).success) throw new Error('备份时间无效')
  const raw: Partial<Record<Part, unknown>> = {}
  for (const part of parts) {
    const json = await read(part)
    if (await sha256Hex(json) !== manifest.sections?.[part]?.sha256) throw new Error(labels[part] + '校验失败')
    raw[part] = JSON.parse(json)
  }
  const data = checked(raw)
  for (const part of parts) {
    if (count(data, part) !== manifest.sections[part].count) throw new Error(labels[part] + '条目数不符')
  }
  return data
}
