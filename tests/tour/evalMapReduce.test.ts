/** eval_map_reduce.py 专用。真实前端模板、分段与合并，只用标记代替模型返回。 */
// @vitest-environment node
import { readFileSync, writeFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import {
  analyzeConnections, chapterSummaryPrompt, generateForLongContent, generateOverallSummary,
  type AICallContext,
} from '@/services/ai/summaryCalls'
import { resolveInputBudget, resolvePostProcessLimits, splitByBudget } from '@/services/ai/outputBudget'

const input = process.env.EVAL_MAP_IN
const output = process.env.EVAL_MAP_OUT
const config = {
  chapterSummary: { fiction: '', nonFiction: '' },
  mindmap: { chapter: '', arrow: '', combined: '' },
  connectionAnalysis: '', overallSummary: '',
}

function recorder(window: number, stage: string) {
  const prompts: string[] = []
  const replies: string[] = []
  const calls: AICallContext = {
    inputBudget: () => resolveInputBudget(window, 2048),
    postProcessLimits: () => resolvePostProcessLimits(window, 2048),
    getCurrentPromptConfig: () => config,
    generateContent: async (prompt) => {
      prompts.push(prompt)
      const reply = '<<' + stage + '-' + prompts.length + '>>'
      replies.push(reply)
      return reply
    },
  }
  return { calls, prompts, replies }
}

function checkMerge({ prompts, replies }: ReturnType<typeof recorder>) {
  const last = prompts.at(-1)!
  let previous = -1
  for (const reply of replies.slice(0, -1)) {
    const index = last.indexOf(reply)
    expect(index).toBeGreaterThan(previous)
    expect(last.lastIndexOf(reply)).toBe(index)
    previous = index
  }
}

it.skipIf(!input || !output)('公版长小说分段、关联分析与全书总结的直通和合并路径', async () => {
  const units = JSON.parse(readFileSync(input!, 'utf8')) as { title: string; text: string }[]
  const template = chapterSummaryPrompt(config, 'fiction')
  const results = []
  for (const window of [131072, 8192]) {
    const segmented = window === 8192
    const chapters = []
    const chapterCalls = []
    for (const [i, unit] of units.entries()) {
      const run = recorder(window, 'chapter-' + i)
      const room = Math.max(1000, run.calls.inputBudget()! - template.length)
      const parts = splitByBudget(unit.text, room)
      const summary = await generateForLongContent(run.calls, template, unit.title, unit.text, 'zh', undefined)
      expect(run.prompts.length).toBe(parts.length === 1 ? 1 : parts.length + 1)
      expect(parts.every((part, j) => run.prompts[j].includes(part))).toBe(true)
      expect(parts.join('').replace(/\s/g, '') === unit.text.replace(/\s/g, '')).toBe(true)
      checkMerge(run)
      chapterCalls.push(run.prompts.length)
      // 两种上下文使用等长的合成章摘要，确保小窗口会触发书级分组。
      chapters.push({ id: String(i), title: unit.title, content: '', summary: summary.padEnd(700, '甲') })
    }
    expect(chapterCalls.some(n => n > 1)).toBe(segmented)
    const links = recorder(window, 'links')
    const connections = await analyzeConnections(links.calls, chapters, 'zh')
    const book = recorder(window, 'book')
    await generateOverallSummary(book.calls, '紅樓夢', chapters, connections, 'zh')
    for (const stage of [links, book]) {
      expect(stage.prompts.length > 1).toBe(segmented)
      const maps = segmented ? stage.prompts.slice(0, -1) : stage.prompts
      for (const chapter of chapters) {
        expect(maps.filter(prompt => prompt.includes(chapter.summary)).length).toBe(1)
      }
      checkMerge(stage)
    }
    expect(book.prompts.at(-1)!.includes(connections)).toBe(true)
    expect(book.prompts.slice(0, -1).some(p => p.includes(connections))).toBe(false)
    results.push({ window, chapterCalls, connectionCalls: links.prompts.length, overallCalls: book.prompts.length })
  }
  writeFileSync(output!, JSON.stringify({ mock: true, realRequests: 0, units: units.length, results }))
})
