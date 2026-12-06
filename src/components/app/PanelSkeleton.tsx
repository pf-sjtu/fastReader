import { Skeleton } from '@/components/ui/skeleton'
/** 懒加载面板的占位骨架（避免出现「点了没反应」的空白期） */
export function PanelSkeleton() {
  return (
    <div className="space-y-2 py-2">
      <Skeleton variant="block" width="w-1/3" />
      <Skeleton width="w-2/3" />
      <Skeleton width="w-1/2" />
    </div>
  )
}
