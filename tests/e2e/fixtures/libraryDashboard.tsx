import { createRoot } from 'react-dom/client'
import '@/index.css'
import i18n from '@/i18n'
import { LibraryView } from '@/components/library/LibraryView'
import { useLibraryStore } from '@/services/library/libraryStore'
import { applyScan, emptyIndex } from '@/services/library/libraryIndex'
import { useWebDAVStore } from '@/stores/webdav'
import { useCollectionsStore } from '@/stores/collections'
import { bookIdOf } from '@/services/library/bookId'
import { useBatchQueueStore } from '@/stores/batchQueueStore'

await i18n.changeLanguage('zh')
useWebDAVStore.setState(s => ({ webdavConfig: { ...s.webdavConfig, enabled: true, syncPath: '/s', browsePath: '/s' } }))
useCollectionsStore.setState(s => ({ doc: { ...s.doc, lists: {
  weekend: { name: '周末书单', createdAt: 1, items: { [bookIdOf('同名.epub')]: { pos: 1, title: '同名' } } },
} } }))
const files = ['同名.epub', '同名.pdf'].map(name => ({ path: '/s/' + name, size: 1024, mtime: 'm', etag: '"v1"' }))
const { index } = applyScan(emptyIndex(), files, { now: 1, summaryNames: new Set(), summaryNameOf: n => n + '.md' })
useLibraryStore.setState({
  index, fresh: true, catalogLoaded: true,
  loadMirror: async () => {}, loadCatalog: async () => {},
})
export function Fixture() {
  const queue = useBatchQueueStore(s => s.queue)
  return <main className="mx-auto max-w-5xl p-3">
    <LibraryView onOpenBook={() => { throw new Error('误开原文') }} />
    <output data-testid="queue">{queue.length}</output>
  </main>
}
createRoot(document.getElementById('root')!).render(<Fixture />)
