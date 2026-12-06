import { cn } from '@/lib/utils'

/** 书库工具栏、标签条、书单条共用的 chip 与下拉样式（单独成文件：组件文件只能导出组件） */
export const SELECT_CLASS = 'h-8 rounded-md border bg-background px-2 text-xs focus-visible:outline-2 focus-visible:outline-ring'

export const chip = (active: boolean) =>
  cn(
    'min-h-8 rounded-full border px-3 text-xs transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring',
    active && 'bg-primary text-primary-foreground hover:bg-primary/90'
  )
