// 配置对话框：只做组合；各分区自行读写 store（即时保存）
import { lazy, Suspense, useState } from 'react'
import { useSettingsStore, type ConfigTab, type SettingsRequest } from '@/stores/openSettings'
import { useTranslation } from 'react-i18next'
import { Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PromptEditor } from './PromptEditor'
import { WebDAVConfig } from './WebDAVConfig'
import { AIProviderConfig } from './AIProviderConfig'
import { FontSettings } from './FontSettings'
import { ConfigExportImport } from '../ConfigExportImport'
import { RateLimitSection } from './config/RateLimitSection'
import { ProcessingSection } from './config/ProcessingSection'
import { ChapterSection } from './config/ChapterSection'
import { ChapterPreview } from './config/ChapterPreview'

/** 页签 value → 标题文案 key（标题跟随当前页签） */
const TAB_TITLE_KEY = {
  'ai-providers': 'config.tabs.providers',
  processing: 'config.tabs.processing',
  prompts: 'promptEditor.title',
  webdav: 'config.tabs.webdav',
  fonts: 'config.tabs.fonts',
  'export-import': 'config.tabs.exportImport',
} as const
const LocalDataPanel = lazy(() => import('../localData/LocalDataPanel').then(m => ({ default: m.LocalDataPanel })))

interface ConfigDialogProps {
  processing: boolean
  file: File | null
  triggerLabel?: string
  request?: SettingsRequest
}

export function ConfigDialog({ processing, file, triggerLabel, request }: ConfigDialogProps) {
  const { t, i18n } = useTranslation()
  const zh = !i18n.language?.startsWith('en')
  // 手动切页和关闭只对当次请求有效。即使旧弹窗还在退出动画中，新请求也应立即生效。
  const [view, setView] = useState<{ request?: SettingsRequest; open: boolean; tab: ConfigTab }>({
    open: false, tab: 'ai-providers',
  })
  const { open, tab } = request && request !== view.request ? { open: true, tab: request.tab } : view

  return (
    <Dialog open={open} onOpenChange={next => setView({ request, open: next, tab })}>
      {!request && <DialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={processing} className="flex items-center gap-1">
          <Settings className="h-3.5 w-3.5" />
          {triggerLabel ?? t('config.title')}
        </Button>
      </DialogTrigger>}
      <DialogContent className="max-w-[95vw] md:max-w-2xl max-h-[85dvh] w-full grid-rows-[auto_minmax(0,1fr)]"
        onCloseAutoFocus={event => {
          if (!request || request !== useSettingsStore.getState().request) return
          event.preventDefault()
          useSettingsStore.setState({ request: null })
          request.trigger?.focus()
        }}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-wrap break-words">
            <Settings className="h-4 w-4 flex-shrink-0" />
            {t(TAB_TITLE_KEY[tab])}
          </DialogTitle>
          <DialogDescription className="text-wrap break-words">{t('config.description')}</DialogDescription>
        </DialogHeader>
        <Tabs value={tab} onValueChange={v => setView({ request, open, tab: v as ConfigTab })} className="flex min-h-0 w-full min-w-0 flex-col gap-2">
          {/* 页签条留在滚动区外：模型列表很长时页签仍常驻，不必先滚回顶部才能切页签 */}
          {/* 页签条允许换行：窄屏下 6 个中文标签的 min-content 合计约 621px，单行会把弹窗撑宽 */}
          {/* 触发器高度必须写死 h-9：基类是 h-[calc(100%-1px)]，折行后按整条高度算，第二行会压到下方滚动区 */}
          <TabsList className="flex flex-wrap w-full h-auto min-w-0 gap-1 p-1">
            <TabsTrigger value="ai-providers" className="h-9 flex-1 min-w-fit">{t('config.tabs.providers')}</TabsTrigger>
            <TabsTrigger value="processing" className="h-9 flex-1 min-w-fit">{t('config.tabs.processing')}</TabsTrigger>
            <TabsTrigger value="prompts" className="h-9 flex-1 min-w-fit">{t('promptEditor.title')}</TabsTrigger>
            <TabsTrigger value="webdav" className="h-9 flex-1 min-w-fit">{t('config.tabs.webdav')}</TabsTrigger>
            <TabsTrigger value="fonts" className="h-9 flex-1 min-w-fit">{t('config.tabs.fonts')}</TabsTrigger>
            <TabsTrigger value="export-import" className="h-9 flex-1 min-w-fit">{t('config.tabs.exportImport')}</TabsTrigger>
          </TabsList>

          {/* key=当前页签：切换页签时重置滚动位置，新页签从顶部开始 */}
          <ScrollArea key={tab} className="min-h-0 max-h-[60dvh] w-full min-w-0 pr-4">

            {/* 服务商面板只在页签激活时挂载：目录（models.dev）随之懒加载 */}
            <TabsContent value="ai-providers" className="mt-4">
              <AIProviderConfig />
            </TabsContent>

            <TabsContent value="processing" className="space-y-3 mt-3">
              <RateLimitSection processing={processing} />
              <ProcessingSection processing={processing} />
              <ChapterSection processing={processing} />
              <ChapterPreview open={open} file={file} />
            </TabsContent>

            <TabsContent value="prompts" className="mt-4">
              <PromptEditor />
            </TabsContent>

            <TabsContent value="webdav" className="mt-4">
              <WebDAVConfig />
            </TabsContent>

            <TabsContent value="fonts" className="mt-4">
              <FontSettings />
            </TabsContent>

            <TabsContent value="export-import" className="mt-4 space-y-4">
              <p className="t-note text-muted-foreground">{zh
                ? '配置导出不含笔记、答题、复习、标签和书单。请使用下方的「用户数据备份」。'
                : 'Settings exclude notes, quiz answers, reviews, tags and reading lists. Use the user data backup below.'}</p>
              <ConfigExportImport />
              <Suspense fallback={<p role="status">{zh ? '正在加载用户数据备份…' : 'Loading user data backup…'}</p>}>
                <LocalDataPanel />
              </Suspense>
            </TabsContent>
          </ScrollArea>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}

export default ConfigDialog
