/**
 * 用总结溯源的确定性核验重跑 10.18 的评测产物（`add-reader-workspace` 归档 tasks 10.18 记录的「11 个编造项」）。
 *
 * 原文取自 `tests/tour/eval_v3_genres.py` 的合成样本（Python 字面量，这里按引号拼回），总结取自评测产物目录。
 * 用法：
 *
 *   EVAL_TRACE_DIR=.tmp/eval-genres5 pnpm exec vitest run tests/tour/tracebackEval.test.ts
 *
 * 没给环境变量就跳过（CI 里不该因为缺评测产物而红）。只读、不调模型。
 */
// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { splitChapterMeta } from '@/services/prompts/chapterMeta'
import { indexSource } from '@/services/traceback/anchors'
import { summaryUnits } from '@/services/traceback/units'
import { entityVariants, verifyChapter } from '@/services/traceback/verify'
import { splitBlocks } from '@/services/source/locator'

const dir = process.env.EVAL_TRACE_DIR
const SAMPLES: Record<string, string> = { 中文小说: 'ZH_FIC', 英文小说: 'EN_FIC', 英文非虚构: 'EN_NONFIC' }

/** 从 Python 源码里取 `NAME = ( "..." "..." ) * 2` 形式的字面量 */
function pySample(name: string): string {
  const py = readFileSync(resolve('tests/tour/eval_v3_genres.py'), 'utf8')
  const start = py.indexOf(`${name} = (`)
  const end = py.indexOf('\n)', start)
  const body = py.slice(start, end)
  const text = [...body.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join('')
  const times = /\)\s*\*\s*(\d+)/.exec(py.slice(end, end + 12))?.[1]
  return text.repeat(Number(times ?? 1))
}

describe.skipIf(!dir)('10.18 评测产物 · 确定性核验', () => {
  it('逐份输出未在原文中找到的项', () => {
    const report: Record<string, unknown> = {}
    for (const [label, varName] of Object.entries(SAMPLES)) {
      const source = indexSource(splitBlocks(pySample(varName)))
      for (let run = 0; run < 3; run++) {
        const file = join(resolve(dir!), `${label}-${run}.md`)
        if (!existsSync(file)) continue
        const { text, meta } = splitChapterMeta(readFileSync(file, 'utf8'))
        const items = verifyChapter({ units: summaryUnits(text), source, entities: entityVariants(meta) })
        report[`${label}-${run}`] = {
          checked: items.length,
          notFound: items.filter((i) => !i.found).map((i) => `${i.kind}:${i.text}`),
        }
      }
    }
    console.info('[traceback-1018]', JSON.stringify(report, null, 1))
    expect(Object.keys(report).length).toBeGreaterThan(0)
  })
})
