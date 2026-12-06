import { fingerprintBook } from '@/services/crossBook/record'
import { syntheticShelf } from '../cross-book-search/synthetic'
import cases from './materials-cases.json'

/** 用既有合成书库生成固定频次与长度的总结，生产检索器不参与生成预期。 */
export function crossStudyShelf() {
  const index = syntheticShelf(cases.chapterFrequencies.length)
  return {
    ...index,
    books: index.books.map((book, i) => fingerprintBook({
      ...book,
      chapters: cases.chapterFrequencies[i].map((frequency, j) => ({
        title: `专题 ${j + 1}`, sourceId: `chapter-${j}`,
        text: `${cases.topic.repeat(frequency)}${'合成摘要。'.repeat(30)}`,
      })),
      overall: '全书综述第一段\n这一段不随第一段发给模型',
      entities: [],
    })),
  }
}
