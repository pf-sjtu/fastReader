import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

function groups(file, variant) {
  const data = JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
  const list = new Map()
  for (const run of data.runs) {
    if (variant && run.variant !== variant) continue
    const key = [run.kind, run.width, run.cache].join(' ')
    if (!list.has(key)) list.set(key, [])
    list.get(key).push(run)
  }
  console.log(file, variant ?? '', data.utc, data.browser, data.cpu)
  console.log('|样本、宽度与缓存|解析|预检|首次操作|提取阻塞|渲染阻塞|滚动长任务数|滚动阻塞|慢帧数|帧间隔|画布|图表完成|')
  console.log('|---|---|---|---|---|---|---|---|---|---|---|---|')
  const metrics = ['parse', 'preflight', 'ready', 'extractionBlock', 'renderBlock', 'scrollTasks',
    'scrollBlock', 'slowFrames', 'maxFrame', 'peak', 'chartsReady']
  for (const [key, runs] of list) {
    assert.deepEqual(runs.map(r => r.round), [1, 2, 3, 4, 5])
    const cells = metrics.map(name => {
      if (runs[0][name] == null) return '—'
      const vals = runs.map(r => r[name]).sort((a, b) => a - b)
      return [vals[2], vals[4]].map(v => +v.toFixed(1)).join('/')
    })
    console.log('|' + [key, ...cells].join('|') + '|')
  }
  return { data, list }
}

const baseline = groups('baseline.json')
if (!process.argv.includes('--baseline')) {
  const before = groups('paired-md-epub.json', 'before')
  const after = groups('paired-md-epub.json', 'after')
  assert.equal(before.list.size, 8)
  assert.equal(after.list.size, 8)
  assert.ok(after.data.reference)
  assert.equal(baseline.data.browser, after.data.browser)
  for (const key of ['cpu', 'os', 'arch', 'browser']) assert.equal(after.data[key], before.data[key])
  assert.equal(after.data.parity.chapters, 1000)
  for (const [key, runs] of before.list) {
    if (!/^(md|epub) /.test(key)) continue
    const next = after.list.get(key)
    for (const r of [...runs, ...next]) {
      assert.equal(r.bytes, baseline.list.get(key)[0].bytes)
      assert.equal(r.chapters, baseline.list.get(key)[0].chapters)
    }
    const ratio = (metric, index) => {
      const value = rows => rows.map(r => r[metric]).sort((a, b) => a - b)[index]
      return value(next) / value(runs)
    }
    const block = ratio('extractionBlock', 4)
    const ready = ratio('ready', 2)
    console.log(key, '最长提取阻塞降低', (100 - 100 * block).toFixed(1) + '%', '首次操作中位数变化', (100 * ready - 100).toFixed(1) + '%')
    if (block > 0.7 || ready > 1.1) process.exitCode = 1
  }
}
