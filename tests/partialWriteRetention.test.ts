import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import { clearPending, listPending } from '@/services/cloudWrite/pending'
import { writeLocal, type WritebackIO } from '@/services/regeneration/cloudWriteback'

afterEach(async () => {
  for (const job of await listPending()) await clearPending(job.id)
})

it.each(['428', 'weak-md', 'weak-hash'])('首次局部写入 %s，保留可重试的本机修改，不保留原文、不降级', async mode => {
  const source = 'sha256-' + 'b'.repeat(64)
  const md = '<!--\nsource: ' + source + '\n-->\n\n## 章节摘要\n\n### 正文\n\n旧摘要'
  const target = JSON.stringify(['test', 'test', '/books'])
  const io: WritebackIO = {
    target,
    read: async path => {
      if (path.endsWith('.md')) return { status: 'ok', text: md, etag: mode === 'weak-md' ? 'W/"2"' : '"2"' }
      if (path.endsWith('.hash.json') && mode === 'weak-hash') return { status: 'ok', text: '{}', etag: 'W/"2"' }
      return { status: 'missing' }
    },
    write: vi.fn(async () => 'unsupported' as const),
  }
  const input = {
    fileName: 'local.md', source, localOrder: [{ title: '正文' }],
    changes: [{ title: '正文', summary: '付费摘要', content: '测试原文章节', extractionDepth: 'deep' as const }],
  }
  const expected = { status: 'local-only', reason: mode === '428' ? 'unsupported' : 'no-etag' }
  expect(await writeLocal(input, io)).toEqual(expected)
  const saved = await listPending()
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatchObject({ target, local: { changes: [{ summary: '付费摘要', extractionDepth: 'deep' }] } })
  expect(JSON.stringify(saved)).not.toContain('测试原文章节')
  expect(io.write).toHaveBeenCalledTimes(mode === '428' ? 1 : 0)
  if (mode === '428') expect(io.write).toHaveBeenCalledWith(expect.any(String), expect.any(String), { etag: '"2"' })
  expect(await writeLocal(saved[0].local!, io, saved[0].id)).toEqual(expected)
  expect(await listPending()).toHaveLength(1)
})
