import { lazy, Suspense, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import type { LibraryView } from '@/components/library/LibraryView'
import type { BookProcessing } from './types'

const Library = lazy(() =>
  import('@/components/library/LibraryView').then((m) => ({ default: m.LibraryView }))
)
const ProcessConfig = lazy(() =>
  import('./ProcessConfig').then((m) => ({ default: m.ProcessConfig }))
)

export interface ConfigStepProps {
  book: BookProcessing
  webdavEnabled: boolean
  /** 书库里的一本书被打开（下载 + 走选文件流程） */
  onOpenBook: React.ComponentProps<typeof LibraryView>['onOpenBook']
  onOpenIndexedBook?: React.ComponentProps<typeof LibraryView>['onOpenIndexedBook']
  openingPath: string | null
  /** 已精读的书正在自动进入工作台：显示骨架屏，不闪一下「文件上传与配置」卡 */
  autoOpening?: boolean
  /** 配置页内的两段：书库 / 处理（WebDAV 未启用时只有处理段） */
  section?: 'library' | 'process'
  onLoadFromCloudCache: () => void
  onStartProcessing: () => void
  onSetSelection: (chapterIds: string[]) => void
  /** 桌面端右侧的原文预览栏 */
  preview: ReactNode
}

/** 步骤 1「配置」：书库 → 选文件 → 选章节 → 开始处理 */
/** 进入工作台前的过渡：与工作台三栏同构的骨架，让「点一下 → 进入阅读」看起来是一件事 */
function OpeningSkeleton({ name }: { name: string }) {
  const { t } = useTranslation()
  return (
    <Card role="status" aria-live="polite">
      <CardContent className="space-y-3 py-2">
        <div className="flex items-center gap-2 text-sm">
          <Loader2 className="size-4 animate-spin text-primary" aria-hidden="true" />
          <span className="min-w-0 truncate">{t('library.opening', { title: name })}</span>
        </div>
        <div className="space-y-2" aria-hidden="true">
          <Skeleton width="w-2/3" />
          <Skeleton />
          <Skeleton width="w-5/6" />
        </div>
      </CardContent>
    </Card>
  )
}

export function ConfigStep({ book, webdavEnabled, onOpenBook, onOpenIndexedBook, openingPath, autoOpening = false, section = 'process', onLoadFromCloudCache, onStartProcessing, onSetSelection, preview }: ConfigStepProps) {
  const { file } = book
  if (autoOpening && file) {
    return (
      <div className="min-w-0">
        <OpeningSkeleton name={file.name} />
      </div>
    )
  }
  // 书库段：只看书架。选中一本书后会由 App 自动切到「处理」段，
  // 所以这里不再需要「上传卡」，书架也不会被挤在表单下面看不见。
  if (webdavEnabled && section === 'library') {
    return (
      <div className="min-w-0">
        <Suspense fallback={<Skeleton variant="block" className="h-28" />}>
          <Library onOpenBook={onOpenBook} onOpenIndexedBook={onOpenIndexedBook} openingPath={openingPath} />
        </Suspense>
      </div>
    )
  }
  return (
    <Suspense fallback={<Skeleton variant="block" className="h-28" />}>
      <ProcessConfig
        book={book}
        webdavEnabled={webdavEnabled}
        onLoadFromCloudCache={onLoadFromCloudCache}
        onStartProcessing={onStartProcessing}
        onSetSelection={onSetSelection}
        preview={preview}
      />
    </Suspense>
  )
}
