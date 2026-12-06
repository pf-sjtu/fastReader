import { useTranslation } from 'react-i18next'
import type { AskBasis } from '@/study/askMaterials'

/** 答案旁的依据说明：「仅依据总结」（原文不可用 / 没检到原文）与「原文索引构建中（n/m 章）」 */
export function AskBasisNote({ basis }: { basis: AskBasis }) {
  const { t } = useTranslation()
  const notes: string[] = []
  if (!basis.grounded) notes.push(t('askGrounding.summaryOnly'))
  if (basis.coverage) notes.push(t('askGrounding.building', basis.coverage))
  if (!notes.length) return null
  return (
    <p className="mt-1.5 text-xs leading-snug text-muted-foreground" data-testid="ask-basis">
      {notes.join(' · ')}
    </p>
  )
}
