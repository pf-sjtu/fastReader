/**
 * EPUB 表格 → 纯文本（只用于送给模型的正文，阅读面板 HTML 不经过这里）
 *
 * - 至少 2 行 2 列的数据表 → GFM 表格；合并单元格展开成矩形网格，被覆盖的位置留空
 * - 1 行或 1 列的排版用表格 → 返回 null，调用方按原有块级规则逐格输出
 * - 嵌套在单元格里的表格 → 单行：格之间 ` / `，行之间 `；`
 *
 * 单元格文字由调用方的 renderCell 给出（与正文同一套转换规则），这里只管网格与拼接。
 */

type CellRenderer = (cell: Element) => string

const isTag = (el: Element, ...tags: string[]): boolean => tags.includes(el.localName.toLowerCase())

/** 本表自己的行（不含嵌套表格的行） */
function ownRows(table: Element): { row: Element; inHead: boolean }[] {
  const rows: { row: Element; inHead: boolean }[] = []
  for (const child of Array.from(table.children)) {
    if (isTag(child, 'tr')) rows.push({ row: child, inHead: false })
    else if (isTag(child, 'thead', 'tbody', 'tfoot')) {
      const inHead = isTag(child, 'thead')
      for (const tr of Array.from(child.children)) if (isTag(tr, 'tr')) rows.push({ row: tr, inHead })
    }
  }
  return rows
}

const spanOf = (cell: Element, attr: string): number => {
  const n = parseInt(cell.getAttribute(attr) ?? '1', 10)
  return Number.isFinite(n) && n > 1 ? Math.min(n, 100) : 1
}

/** 展开 colspan / rowspan：内容只放在左上角那一格，被覆盖的格为空串；行长不足的补空串 */
export function tableGrid(table: Element, renderCell: CellRenderer): string[][] {
  const rows = ownRows(table)
  const grid: string[][] = []
  /** 被 rowspan 占住的位置：rowIndex → 列集合 */
  const reserved = new Map<number, Set<number>>()
  rows.forEach(({ row }, r) => {
    const line: string[] = (grid[r] = grid[r] ?? [])
    const taken = reserved.get(r) ?? new Set<number>()
    let col = 0
    for (const cell of Array.from(row.children)) {
      if (!isTag(cell, 'td', 'th')) continue
      while (taken.has(col)) line[col++] = ''
      const colspan = spanOf(cell, 'colspan')
      const rowspan = spanOf(cell, 'rowspan')
      line[col] = renderCell(cell)
      for (let k = 1; k < colspan; k++) line[col + k] = ''
      for (let dr = 1; dr < rowspan; dr++) {
        const set = reserved.get(r + dr) ?? new Set<number>()
        for (let k = 0; k < colspan; k++) set.add(col + k)
        reserved.set(r + dr, set)
      }
      col += colspan
    }
    // 行尾仍被上方 rowspan 占住的格
    for (const c of [...taken].sort((a, b) => a - b)) if (c >= col) line[c] = ''
  })
  const width = Math.max(0, ...grid.map((l) => l.length))
  for (const line of grid) for (let c = 0; c < width; c++) line[c] = line[c] ?? ''
  // thead 的行排在最前：表头取 thead 首行；否则首行（全 th 或普通行）充当表头——GFM 只能有一行表头
  const headCount = rows.filter((r) => r.inHead).length
  return headCount > 0
    ? [...grid.filter((_, i) => rows[i].inHead), ...grid.filter((_, i) => !rows[i].inHead)]
    : grid
}

const cellText = (s: string): string => s.replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim()

/** 数据表 → GFM；排版用表格（不足 2 行或 2 列）返回 null */
export function tableToMarkdown(table: Element, renderCell: CellRenderer): string | null {
  const grid = tableGrid(table, renderCell)
  const width = grid[0]?.length ?? 0
  if (grid.length < 2 || width < 2) return null
  // 表头：thead 或全 th 首行，没有时也以首行充当表头（GFM 必须有表头行）
  const fmt = (cells: string[]) => `| ${cells.map(cellText).join(' | ')} |`
  const lines = [fmt(grid[0]), `| ${Array(width).fill('---').join(' | ')} |`, ...grid.slice(1).map(fmt)]
  return lines.join('\n')
}

/** 嵌套表格 → 单行文本：格之间 ` / `，行之间 `；`（空格略过） */
export function tableToInline(table: Element, renderCell: CellRenderer): string {
  const grid = tableGrid(table, renderCell)
  return grid
    .map((row) => row.map((c) => c.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' / '))
    .filter(Boolean)
    .join('；')
}
