import { expect, it, vi } from 'vitest'
import { useConfigStore } from '@/stores/configStore'
import { captureRunConfig } from '@/services/runConfig'
import { AIService } from '@/services/ai'

it('Ollama 两次直连都使用本轮开始时的本机地址、模型与模板', async () => {
  const state = useConfigStore.getState()
  const aiConfig = { ...state.aiConfig, provider: 'ollama' as const, model: 'llama3', apiUrl: 'http://localhost:11434' }
  const promptConfig = structuredClone(state.promptConfig)
  promptConfig.chapterSummary.nonFiction = 'original {{title}} {{content}}'
  const run = captureRunConfig({ ...state, aiConfig, promptConfig })
  const ai = new AIService(run.aiConfig, run.promptConfig, run.aiServiceOptions)
  const send = vi.fn(async (_url: string, _options: RequestInit) => {
    aiConfig.apiUrl = 'http://localhost:12222'
    aiConfig.model = 'new-model'
    promptConfig.chapterSummary.nonFiction = 'changed {{title}} {{content}}'
    return Response.json({ message: { content: '摘要' }, done: true })
  })
  vi.stubGlobal('fetch', send)
  try {
    for (const title of ['第一章', '第二章']) {
      await ai.summarizeChapter(title, '正文'.repeat(100), 'non-fiction', 'zh')
    }
    expect(send).toHaveBeenCalledTimes(2)
    for (const [url, init] of send.mock.calls) {
      expect(url).toBe('http://localhost:11434/api/chat')
      const body = JSON.parse(String(init.body))
      expect(body.model).toBe('llama3')
      expect(body.messages.at(-1).content).toContain('original')
    }
  } finally {
    vi.unstubAllGlobals()
  }
})
