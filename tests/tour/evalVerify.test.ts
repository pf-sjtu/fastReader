/**
 * 评测框架的核验桥接（`tests/tour/eval_core/verify.py` 调用）：
 * 读 EVAL_VERIFY_IN（JSON 数组 `{id, source, reply}`），对每份生成结果跑总结溯源的零成本核验，
 * 把「未在原文中找到」的项写到 EVAL_VERIFY_OUT（`{id: [{kind,text}]}`）。只读、不调模型；没给环境变量就整个跳过。
 *
 * 核验规则全部来自 `src/services/traceback/verify.ts`，评测与网页同口径，这里不加任何规则。
 */
// @vitest-environment node
import { readFileSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { splitChapterMeta } from '@/services/prompts/chapterMeta'
import { indexSource } from '@/services/traceback/anchors'
import { summaryUnits } from '@/services/traceback/units'
import { entityVariants, verifyChapter } from '@/services/traceback/verify'
import { splitBlocks } from '@/services/source/locator'

const inPath = process.env.EVAL_VERIFY_IN
const outPath = process.env.EVAL_VERIFY_OUT

interface Job {
  id: string
  source: string
  reply: string
}

describe.skipIf(!inPath || !outPath)('评测核验桥接', () => {
  it('逐份输出未在原文中找到的项', () => {
    const jobs = JSON.parse(readFileSync(inPath!, 'utf8')) as Job[]
    const out: Record<string, { kind: string; text: string }[]> = {}
    const sourceCache = new Map<string, ReturnType<typeof indexSource>>()
    for (const job of jobs) {
      let source = sourceCache.get(job.source)
      if (!source) {
        source = indexSource(splitBlocks(job.source))
        sourceCache.set(job.source, source)
      }
      const { text, meta } = splitChapterMeta(job.reply)
      const items = verifyChapter({ units: summaryUnits(text), source, entities: entityVariants(meta) })
      out[job.id] = items.filter((i) => !i.found).map((i) => ({ kind: i.kind, text: i.text }))
    }
    writeFileSync(outPath!, JSON.stringify(out), 'utf8')
    expect(Object.keys(out)).toHaveLength(jobs.length)
  })
})
