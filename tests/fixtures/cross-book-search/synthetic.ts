import { bookKeyOf } from '@/services/artifacts/envelope'
import { fingerprintBook, indexNotes, SUMMARY_SUFFIX, type IndexedBook, type IndexedNote, type IndexedNotes } from '@/services/crossBook/record'
import type { CrossBookIndex } from '@/services/crossBook/store'

export const SYNTHETIC_QUERIES = [
  '科举 士绅', '波拿巴', 'ＧＤＰ', '粮价 城镇', '河流', '制度', '教育', '灌溉', '地方', '县志',
  '人口 迁移', '税收', '相对价格', '供求', '生态', '商品', '市场 运输', 'archive', '民间 组织', '没有对应词',
]

function syntheticNote(id: string, color: IndexedNote['color'], label: string): IndexedNote {
  return {
    id, chapterId: 'chapter-0', chapterIndex: 0, chapterTitle: '主题 1', quote: '合成划线 ' + label,
    comment: '读书批注 ' + label, color, createdAt: 1700000000000, updatedAt: 1700000000000 + Number(id),
  }
}

/** 确定性生成约 80 KB/本的纯合成总结，不读取本机书库。 */
export function syntheticShelf(count = 646): CrossBookIndex {
  const books: IndexedBook[] = []
  const notes: IndexedNotes[] = []
  const bytes = new TextEncoder()
  for (let i = 0; i < count; i++) {
    const title = '合成书 ' + String(i).padStart(3, '0')
    const author = '合成作者 ' + (i % 19)
    const bookKey = bookKeyOf({ title, author })
    const chapters = Array.from({ length: 8 }, (_, chapter) => {
      const query = SYNTHETIC_QUERIES[(i + chapter) % (SYNTHETIC_QUERIES.length - 1)]
      const label = (chapter === 0 && i < SYNTHETIC_QUERIES.length - 1) || (i + chapter) % 31 === 0 ? query : '样本 ' + i + '.' + chapter
      const paragraph = '本节比较不同年份的观察值。样本覆盖多个城市，表格记录了分组后的平均值与差异。'
      const prefix = label + '\n' + (paragraph + '\n').repeat(65)
      return { title: '主题 ' + (chapter + 1), text: prefix + 'x'.repeat(10_000 - bytes.encode(prefix).length), sourceId: 'chapter-' + chapter }
    })
    const entities = i % 7 === 0 ? [{ name: '拿破仑', aliases: ['波拿巴'], chapter: 0 }] : []
    books.push(fingerprintBook({
      id: title + SUMMARY_SUFFIX, fileName: title + '.epub', title, author, bookKey, chapters,
      overall: '合成全书综述', connections: '合成章节关联', inlineEntities: [], entities, contentHash: '',
    }))
    notes.push({ id: 'notes-' + i, title, bookKey, notes: [syntheticNote(String(i), (i % 4 + 1) as IndexedNote['color'], title)] })
  }
  const sourceNotes = [
    { ...syntheticNote('999', 2, '改名书保留笔记'), prefix: '', suffix: '' },
    { ...syntheticNote('1000', 2, '已删除的合成笔记'), prefix: '', suffix: '', deleted: true },
  ]
  notes.push({ id: 'renamed', title: '旧书名', bookKey: '旧书名|合成作者', notes: indexNotes(sourceNotes) })
  return { books, notes, updatedAt: 1700000000000, builtAt: 1700000000000 }
}
