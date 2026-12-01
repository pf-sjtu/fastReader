import 'fake-indexeddb/auto'
import { it, expect, vi } from 'vitest'
import { createArtifactOutbox } from '@/services/artifacts/outbox'
import { useConfigStore } from '@/stores/configStore'

it('重新创建队列后从 IndexedDB 恢复各标签页的任务，只向原目标补推', async () => {
  const setServer = useConfigStore.getState().setWebDAVServerUrl
  const server = useConfigStore.getState().webdavConfig.serverUrl
  const failed = vi.fn(async () => false)
  const a = createArtifactOutbox<string>('test-reload', 0, () => true, failed)
  const b = createArtifactOutbox<string>('test-reload', 0, () => true, failed)
  const sent = vi.fn(async () => true)
  const restored = createArtifactOutbox<string>('test-reload', 0, () => true, sent)
  try {
    a.enqueue('same-book', 'first tab')
    b.enqueue('same-book', 'second tab')
    await vi.waitFor(() => expect(failed.mock.calls.length).toBeGreaterThanOrEqual(2))
    a.reset()
    b.reset()
    setServer('https://different.example.test')
    restored.schedule()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sent).not.toHaveBeenCalled()
    setServer(server)
    restored.schedule()
    await vi.waitFor(() => {
      expect(sent).toHaveBeenCalledWith('same-book', 'first tab')
      expect(sent).toHaveBeenCalledWith('same-book', 'second tab')
    })
  } finally {
    a.reset()
    b.reset()
    restored.reset()
    setServer(server)
  }
})
