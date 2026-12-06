import { useTranslation } from 'react-i18next'
import { CircleHelp, MessageCircleQuestion } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { dispatchSelectionAsk, type SelectionAskDetail } from '@/study/selectionAskEvents'

/** 工具条上每个按钮的估算宽度（布局用：工具条宽度 = 按钮数 × 它 + 内边距） */
export const SELECTION_BUTTON_WIDTH = 72

interface Props extends Omit<SelectionAskDetail, 'explain'> {
  /** 点完之后（收起工具条、清掉选区） */
  onDone?: () => void
}

/**
 * 选区工具条上的「问 AI / 解释」：总结正文与原文页签的工具条共用。
 * 只把选区带进问书面板并预填（经窗口事件交给阅读工作台），不发任何模型请求。
 */
export function SelectionAskButtons({ onDone, ...detail }: Props) {
  const { t } = useTranslation()
  const fire = (explain: boolean) => {
    dispatchSelectionAsk({ ...detail, explain })
    onDone?.()
  }
  return (
    <>
      <Button size="xs" variant="ghost" onClick={() => fire(false)} data-testid="selection-ask">
        <MessageCircleQuestion className="size-3.5" />
        {t('selectionAsk.ask')}
      </Button>
      <Button size="xs" variant="ghost" onClick={() => fire(true)} data-testid="selection-explain">
        <CircleHelp className="size-3.5" />
        {t('selectionAsk.explain')}
      </Button>
    </>
  )
}
