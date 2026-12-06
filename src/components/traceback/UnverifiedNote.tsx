import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, SearchX } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { VerifyItem } from '@/services/traceback/verify'

interface Props {
  /** 本章未在原文中找到的项（调用方已过滤 found=false） */
  items: readonly VerifyItem[]
  /** 点某一项：正文滚到该项所在段落，对照栏打开本章原文 */
  onJump: (item: VerifyItem) => void
}

/**
 * 章节卡上的「N 处未在原文中找到」及明细。措辞只说「未找到」，不说错误 / 编造：
 * 数字写法、译名不同都会落到这里，结论交给人对照原文判断。外观保持安静（不用警告色）。
 */
export function UnverifiedNote({ items, onJump }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const listId = useId()
  if (!items.length) return null
  return (
    <div className="mb-2 t-note text-muted-foreground">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <SearchX className="size-3.5 shrink-0" aria-hidden />
        {t('traceback.unverified.count', { count: items.length })}
        <ChevronDown className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div id={listId} className="mt-1 space-y-1 pl-1">
          <p>{t('traceback.unverified.hint')}</p>
          <ul className="space-y-0.5">
            {items.map((item, i) => (
              <li key={`${item.kind}:${item.text}:${i}`}>
                <button
                  type="button"
                  onClick={() => onJump(item)}
                  className="flex w-full min-w-0 items-baseline gap-2 rounded-md px-1 py-0.5 text-left outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <span className="shrink-0">{t(`traceback.kind.${item.kind}`)}</span>
                  <span className="min-w-0 truncate text-foreground">{item.text}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
