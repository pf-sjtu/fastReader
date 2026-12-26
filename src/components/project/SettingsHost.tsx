import { lazy, Suspense } from 'react'
import { useSettingsStore } from '@/stores/openSettings'

const ConfigDialog = lazy(() => import('./ConfigDialog'))

/** 书库和工作台也能直达设置。只在收到请求时加载弹窗。 */
export function SettingsHost({ processing, file }: { processing: boolean; file: File | null }) {
  const request = useSettingsStore(s => s.request)
  return request && (
    <Suspense fallback={null}>
      <ConfigDialog processing={processing} file={file} request={request} />
    </Suspense>
  )
}
