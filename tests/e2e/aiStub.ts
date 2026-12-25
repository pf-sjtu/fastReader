import type { BrowserContext, Route } from '@playwright/test'
import { chapters } from './fixtures/makeEpub'

export const summaries = [
  '灯塔值守依靠清晰的交班记录。',
  '潮位观测需要固定位置和一致的读数方法。',
  '航图要用实地复测来校正。',
] as const

const connections = '值守日志、潮位簿和航图把同一片港口的观测记录连了起来。'
const overall = '灯塔手记说明港口安全依赖持续记录、交叉核对和现场复测。'
const charts = JSON.stringify({
  version: 1,
  entityGraph: {
    nodes: [
      { id: 'tower', name: '灯塔', type: '地点', description: '值守员记录雾讯的位置', importance: 8 },
      { id: 'harbor', name: '码头', type: '地点', description: '观测员读水尺的位置', importance: 7 },
    ],
    edges: [],
  },
})
const study = JSON.stringify({
  version: 1,
  chapters: chapters.map(({ title }, index) => ({
    chapterTitle: title,
    oneLiner: summaries[index],
    points: [summaries[index]],
    terms: [],
  })),
})
const quiz = JSON.stringify({
  version: 1,
  questions: [{
    type: 'short',
    chapterTitle: chapters[1].title,
    question: '潮位观测怎样减少读数误差？',
    answer: '在固定位置读数，并等水面复平后复测。',
  }],
})

function chapterSummary(index: number) {
  const { body, title } = chapters[index]
  const meta = { oneLine: summaries[index], takeaways: ['记录观测', '复核结果', '交接信息'], entities: [], terms: [] }
  return `${summaries[index]}\n\n${body}\n\n${title}用具体工作说明记录如何供别人复核。只记结果难以辨别偶发误差，同时标出时刻和方法，下一班才能接着检查。\n\n记录的哪些细节能帮助后来的人重复这项观测？\n\n现场条件变化时应该怎样调整原来的记录方法？\n\n前后两次结果不同时应该先回查哪一项依据？\n\n<!--juhua:meta-->\n${JSON.stringify(meta)}`
}

function resolvePrompt(prompt: string) {
  if (prompt.includes('任务：分析以下各章节之间的关系')) return { kind: 'connections', content: connections } as const
  if (prompt.includes('全面总结报告')) return { kind: 'overall', content: overall } as const
  if (prompt.includes('你是书籍结构化分析助手')) return { kind: 'charts', content: charts } as const
  if (prompt.includes('你是学习助手。根据下面每一章的总结')) return { kind: 'study', content: study } as const
  if (prompt.includes('你是出题老师。根据下面的章节总结')) return { kind: 'quiz', content: quiz } as const
  if (prompt.includes('你是图书目录结构分析员')) {
    const list = prompt.match(/待判断的目录条目（entries，JSON）\s*(\[[^\n]*\])/u)?.[1]
    if (!list) throw new Error('目录层级请求缺少条目')
    const entries: Array<{ id: number }> = JSON.parse(list)
    return { kind: 'toc', content: JSON.stringify({ levels: entries.map(({ id }) => ({ id, level: 1 })) }) } as const
  }
  const index = chapters.findIndex(({ marker }) => prompt.includes(marker))
  if (index >= 0 && prompt.includes('章节标题：')) return { kind: 'chapter', index, content: chapterSummary(index) } as const
  throw new Error('未识别的模型提示词')
}

const loopback = (host: string) => host === 'localhost' || host === '127.0.0.1'

export async function installAiStub(context: BrowserContext) {
  const calls = { chapter: 0, connections: 0, overall: 0, charts: 0, toc: 0, study: 0, quiz: 0 }
  const external: string[] = []
  const unexpected: string[] = []
  const failures = new Map<number, { status: number; message: string; body?: unknown; source?: 'upstream' | 'auth' | 'proxy' }>()

  async function answer(route: Route) {
    try {
      const request = route.request()
      const body: { model: string; messages: { content: string }[] } = request.postDataJSON()
      const response = resolvePrompt(body.messages.map((message) => message.content).join('\n'))
      const { kind, content } = response
      calls[kind]++
      const failure = response.kind === 'chapter' && failures.get(response.index)
      if (failure) {
        await route.fulfill({
          status: failure.status,
          headers: { 'X-Juhua-Error-Source': failure.source ?? 'upstream' },
          json: failure.body ?? { error: { message: failure.message } },
        })
        return
      }
      await route.fulfill({
        json: {
          id: 'smoke-completion',
          object: 'chat.completion',
          model: body.model,
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 },
        },
      })
    } catch (error) {
      unexpected.push(String(error))
      await route.fulfill({ status: 400, json: { error: 'unrecognized_e2e_request' } })
    }
  }

  // 覆盖页面、iframe 和 worker 的 HTTP 请求。先校验目标，再应答同源模型接口。
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (!loopback(url.hostname)) {
      external.push(`${url.origin}${url.pathname}`)
      await route.abort('blockedbyclient')
    } else if (url.pathname === '/api/ai') {
      await answer(route)
    } else {
      await route.continue()
    }
  })
  await context.routeWebSocket((url) => !loopback(url.hostname), (socket) => {
    const url = new URL(socket.url())
    external.push(`${url.origin}${url.pathname}`)
    socket.close()
  })
  return { calls, external, unexpected, failures }
}
