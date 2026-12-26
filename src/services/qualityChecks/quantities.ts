import { extractNumbers, toHalfWidth } from '@/services/traceback/numbers'

interface Quantity {
  text: string
  key: string
  measure: string
  block: number
  notable: boolean
  arabic: boolean
  ambiguous: boolean
}

// 数值和「万、亿、千、成」沿用溯源口径。保留物理单位，只比较同单位的值。
const MEASURE = /^(?:人民币|美元|欧元|港元|日元|英镑|元|美分|平方公里|平方米|立方米|公顷|亩|公里|千米|厘米|毫米|海里|英里|英尺|米|公斤|千克|克|吨|斤|磅|毫升|升|分钟|小时|秒|天|周|个月|月|年|人|户|次|个百分点|个|倍|(?:kg|g|mg|km|cm|mm|m|mi|ft|lb|lbs|ml|l|mph|kwh|kw|mw|usd|eur|percent)\b)/i
const SCALE: Record<string, number> = { thousand: 3, million: 6, billion: 9, trillion: 12 }

// 只读紧邻前缀，兼容 -$12、$-12、负三成。不把区间的分隔符断言为负号。
function prefixOf(text: string, index: number) {
  const before = text.slice(Math.max(0, index - 24), index)
  const prefix = /(?:[+负-]\s*)?(?:[$€£¥￥]\s*)?(?:[+负-]\s*)?$/.exec(before)?.[0] ?? ''
  const signed = /[+负-]/.test(prefix)
  const left = before.slice(0, before.length - prefix.length).trimEnd()
  return {
    prefix, currency: prefix.match(/[$€£¥￥]/)?.[0] ?? '',
    negative: /[负-]/.test(prefix),
    ambiguous: (signed && /[\d%+负-]$/.test(left)) || /[±–—]$/.test(left) || /[+负-].*[+负-]/.test(prefix),
  }
}

function quantities(raw: string, block: number): Quantity[] {
  // 紧贴字母通常是型号，只分开已知单位，不把 MP3、T42 之类当数量。
  const text = toHalfWidth(raw).replace(/[−－]/g, '-').replace(/＋/g, '+')
    .replace(/(\d)(?=(?:kg|g|mg|km|cm|mm|m|mi|ft|lb|lbs|ml|l|mph|kwh|kw|mw)\b)/gi, '$1 ')
  return extractNumbers(text).map(token => {
    const sign = prefixOf(text, token.index)
    const rest = text.slice(token.index + token.text.length).trimStart()
    const percent = token.key.startsWith('p:')
    const scale = /^(?:thousand|million|billion|trillion)\b/i.exec(rest)?.[0] ?? ''
    const tail = rest.slice(scale.length).trimStart()
    const suffix = percent ? '' : MEASURE.exec(tail)?.[0] ?? ''
    const measure = sign.currency + (percent ? '%' : suffix.toLowerCase())
    // 量级和币种是两个维度。按十进制指数平移，避免小数乘法带来的舍入误差。
    const value = token.key.slice(2)
    const scaled = scale ? Number(value + 'e' + SCALE[scale.toLowerCase()]) : Number(value)
    const key = token.key.slice(0, 2) + String(sign.negative ? -scaled : scaled)
    // 不能把未识别的量词和裸数都当成同一空单位。
    const unknown = !percent && !suffix && /^[\p{L}°]/u.test(tail)
    const compound = /^\s*(?:[/／²³]|per\b)/i.test(tail.slice(suffix.length))
    const ambiguous = sign.ambiguous || unknown || compound || (percent && !!(scale || sign.currency)) ||
      !Number.isFinite(scaled) || Math.abs(scaled) > Number.MAX_SAFE_INTEGER
    return {
      key, block, measure, ambiguous, notable: token.notable || !!(measure || scale) && /\d/.test(token.text),
      text: sign.prefix + token.text + (scale ? ' ' + scale : '') + suffix, arabic: /\d/.test(token.text),
    }
  })
}

export function numberCheck(blocks: string[]) {
  const original = blocks.flatMap(quantities)
  return (summary: string, crossLanguage: boolean) => quantities(summary, 0)
    .filter(q => q.notable)
    .map(q => {
      const sameUnit = original.filter(o => !o.ambiguous && (o.measure === q.measure ||
        // 英文年份通常没有后缀，只有四位数字才允许与中文「年」对应。
        (crossLanguage && /^n:\d{4}$/.test(q.key) && [o.measure, q.measure].sort().join() === ',年')))
      const compatible = !q.ambiguous && (!crossLanguage || q.arabic)
      const hits = sameUnit.filter(o => o.key === q.key)
      const distinct = new Set(hits.map(o => o.block))
      if (compatible && hits.length) {
        return { text: q.text, state: 'clear' as const, block: distinct.size === 1 ? hits[0].block : undefined }
      }
      const uncertain = !compatible || (original.length > 0 && !sameUnit.length) ||
        original.some(o => o.key === q.key && (o.ambiguous || o.measure !== q.measure))
      return { text: q.text, state: uncertain ? 'unavailable' as const : 'review' as const }
    })
}
