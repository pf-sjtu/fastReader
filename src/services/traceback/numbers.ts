/**
 * 数字规范化：把「3 成」「百分之三十」「30%」「１２,５００万」「一千二百」这类写法统一成可比较的键。
 *
 * 键的形状：`p:<值>`（百分数；「成」按十倍折成百分数）或 `n:<值>`（普通数，万 / 亿 / 千已乘进值里）。
 * 同一个数的不同写法得到同一个键；「3 万」与「3」是不同的键，不会互相冒认。
 *
 * 只覆盖夹具里列出的写法（`tests/fixtures/summary-traceback/verify-cases.json`），
 * 其余写法接受误报——核验措辞因此是「未在原文中找到」而不是「错误」。纯函数。
 */

export interface NumberToken {
  /** 在输入文本中的原样子串 */
  text: string
  /** 在输入文本中的起始下标 */
  index: number
  key: string
  /** 摘要侧是否值得核验（太小的裸整数、成语里的数字不核验） */
  notable: boolean
}

const CN_DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
const CN_UNIT: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }
const CN_BIG: Record<string, number> = { 万: 1e4, 亿: 1e8 }
const CN_CHARS = '零〇一二两三四五六七八九十百千万亿'

/**
 * 全角数字、小数点、百分号转半角。中文逗号「，」不转：它在正文里几乎都是标点，
 * 转成半角会让「3，500 个」之外的「共 120，其中」被误认成千分位。
 */
export function toHalfWidth(s: string): string {
  return s.replace(/[０-９．％]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
}

/** 中文数字 → 数值；不是合法写法返回 null。支持「二十三」「一千二百」「三万五千」与逐位的「二〇二三」 */
export function parseChineseNumber(s: string): number | null {
  if (!s) return null
  // 逐位写法：只有数字字符、没有单位（年份、编号）
  if ([...s].every((ch) => ch in CN_DIGIT) && s.length > 1) {
    return Number([...s].map((ch) => CN_DIGIT[ch]).join(''))
  }
  let total = 0
  let section = 0
  let digit: number | null = null
  for (const ch of s) {
    if (ch in CN_DIGIT) {
      digit = CN_DIGIT[ch]
    } else if (ch in CN_UNIT) {
      // 「十二」省略了前面的一
      section += (digit ?? (ch === '十' ? 1 : 0)) * CN_UNIT[ch]
      if (digit === null && ch !== '十') return null
      digit = null
    } else if (ch in CN_BIG) {
      section += digit ?? 0
      if (section === 0) return null
      total += section * CN_BIG[ch]
      section = 0
      digit = null
    } else {
      return null
    }
  }
  return total + section + (digit ?? 0)
}

/** 数值 → 键里的字符串：去掉浮点误差 */
const fmt = (v: number): string => String(Math.round(v * 1e6) / 1e6)

const ARABIC = String.raw`\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`
const CN = `[${CN_CHARS}]+`
/**
 * 一个数字记号：
 *   百分之 + 数字            → 百分数
 *   数字 + 可选空白 + 单位    → % / 成 / 万 / 亿 / 千
 * 阿拉伯数字与中文数字两套各写一遍。
 */
const TOKEN_RE = new RegExp(
  String.raw`百分之\s*(${ARABIC}|${CN})|(${ARABIC})\s*(%|成|万|亿|千)?|(${CN})\s*(%|成)?`,
  'g'
)

function scale(value: number, unit: string | undefined): { kind: 'p' | 'n'; value: number } {
  if (unit === '%') return { kind: 'p', value }
  if (unit === '成') return { kind: 'p', value: value * 10 }
  if (unit === '万' || unit === '亿' || unit === '千') return { kind: 'n', value: value * (CN_BIG[unit] ?? CN_UNIT[unit]) }
  return { kind: 'n', value }
}

/** 从文本里取出全部数字记号（全角先转半角；下标按转换后的文本，二者长度一致） */
export function extractNumbers(input: string): NumberToken[] {
  const text = toHalfWidth(input)
  const out: NumberToken[] = []
  for (const m of text.matchAll(TOKEN_RE)) {
    const [raw, pct, arabic, arabicUnit, cn, cnUnit] = m
    const index = m.index ?? 0
    let parsed: { kind: 'p' | 'n'; value: number } | null = null
    let notable = false
    if (pct !== undefined) {
      const v = /\d/.test(pct) ? Number(pct.replace(/,/g, '')) : parseChineseNumber(pct)
      if (v !== null) parsed = { kind: 'p', value: v }
      notable = parsed !== null
    } else if (arabic !== undefined) {
      // 紧贴字母的数字是型号 / 编号（如 T2、MP3），不当数量
      // 只看数字本身前后紧贴的字符（raw 可能带着 `\s*` 吃进来的空白）
      if (/[A-Za-z]/.test(text[index - 1] ?? '') || /[A-Za-z]/.test(text[index + arabic.length] ?? '')) continue
      const v = Number(arabic.replace(/,/g, ''))
      parsed = scale(v, arabicUnit)
      notable = !!arabicUnit || v >= 10 || arabic.includes('.')
    } else if (cn !== undefined) {
      const v = parseChineseNumber(cn)
      if (v === null) continue
      parsed = scale(v, cnUnit)
      // 中文数字噪声大（「一个」「三心二意」「千万别」）：只核验带 % / 成 的、
      // 或以数字开头且至少两个字的写法（「十九」「一百一十二」「八万」）
      const startsWithDigit = cn[0] in CN_DIGIT || cn[0] === '十'
      notable = !!cnUnit || (startsWithDigit && cn.length >= 2 && v >= 10 && !cn.includes('两'))
    }
    if (!parsed) continue
    out.push({ text: raw.trim(), index, key: `${parsed.kind}:${fmt(parsed.value)}`, notable })
  }
  return out
}

/** 文本里出现过的全部数字键（原文侧用：不过滤，任何写法都算出现过） */
export function numberKeys(text: string): Set<string> {
  return new Set(extractNumbers(text).map((t) => t.key))
}
