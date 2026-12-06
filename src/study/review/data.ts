import { z } from 'zod'

const cardSchema = z.looseObject({
  id: z.string().regex(/^(term|quiz|note):.+$/),
  front: z.string().min(1),
  back: z.string().min(1),
  box: z.number().int().min(0).max(6),
  due: z.iso.date(),
  reviews: z.number().int().nonnegative(),
  lapses: z.number().int().nonnegative(),
  sourceStale: z.boolean(),
  updatedAt: z.number().int().nonnegative(),
  deleted: z.boolean().optional(),
})

const reviewSchema = z.object({ cards: z.array(cardSchema) }).refine(
  ({ cards }) => new Set(cards.map((card) => card.id)).size === cards.length,
)

export type ReviewCard = z.infer<typeof cardSchema>
export type CardSnapshot = Pick<ReviewCard, 'id' | 'front' | 'back'>
export type ReviewData = z.infer<typeof reviewSchema>

/** 任何坏条目都使整份信封只读，避免用清洗后的子集覆盖云端。 */
export function readReviewData(raw: unknown): ReviewData | null {
  const parsed = reviewSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}
