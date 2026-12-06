/**
 * 单章重生成测试的共用夹具：jszip 现场造的 EPUB（不含任何真书文本）、计数的假 AI、内存缓存 / 钉选表。
 */
import JSZip from 'jszip'
import type { PipelineAI } from '../../src/services/pipeline/bookPipeline'
import type { RevisionBackend, RevisionBook } from '../../src/services/regeneration/revisionStore'

const NS = 'http://www.w3.org/1999/xhtml'
const para = (label: string) => `${label}的正文内容，用来凑足篇幅。`.repeat(40)
const page = (title: string) =>
  `<?xml version="1.0" encoding="utf-8"?><html xmlns="${NS}"><head><title>${title}</title></head><body><h1>${title}</h1><p>${para(title)}</p></body></html>`

export const FIXTURE_TITLES = ['第一章 起点', '第二章 转折', '第三章 收束']

/** 三章、每章一个文件的最小 EPUB */
export async function buildThreeChapterEpub(): Promise<File> {
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`
  )
  const items = FIXTURE_TITLES.map((_, i) => `<item id="c${i}" href="c${i}.html" media-type="application/xhtml+xml"/>`).join('')
  const refs = FIXTURE_TITLES.map((_, i) => `<itemref idref="c${i}"/>`).join('')
  zip.file(
    'content.opf',
    `<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>合成书</dc:title><dc:creator>某人</dc:creator><dc:language>zh</dc:language><dc:identifier id="uid">regen-test</dc:identifier></metadata><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>${items}</manifest><spine toc="ncx">${refs}</spine></package>`
  )
  const nav = FIXTURE_TITLES.map(
    (t, i) => `<navPoint id="n${i}" playOrder="${i + 1}"><navLabel><text>${t}</text></navLabel><content src="c${i}.html"/></navPoint>`
  ).join('')
  zip.file(
    'toc.ncx',
    `<?xml version="1.0" encoding="utf-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head/><docTitle><text>合成书</text></docTitle><navMap>${nav}</navMap></ncx>`
  )
  FIXTURE_TITLES.forEach((t, i) => zip.file(`c${i}.html`, page(t)))
  const buf = await zip.generateAsync({ type: 'arraybuffer' })
  return {
    name: 'regen-test.epub',
    size: buf.byteLength,
    type: 'application/epub+zip',
    lastModified: 0,
    arrayBuffer: async () => buf.slice(0),
  } as File
}

/** 计数的假 AI：用标签区分不同实例的输出；记录每次收到的附加说明 */
export function countingAI(summaryLabel = '总结') {
  const calls: Array<{ title: string; extra?: string }> = []
  const bookCalls: string[] = []
  let n = 0
  const ai: PipelineAI = {
    summarizeChapter: async (title, _content, _type, _lang, extra) => {
      calls.push({ title, extra })
      n++
      return `「${title}」第 ${n} 次${summaryLabel}。` + '要点展开。'.repeat(30)
    },
    analyzeConnections: async () => {
      bookCalls.push('connections')
      return '章节之间的关联。'.repeat(10)
    },
    generateOverallSummary: async () => {
      bookCalls.push('overall')
      return '全书总结。'.repeat(10)
    },
    generateKeyCharts: async () => {
      bookCalls.push('charts')
      return { version: 1 } as never
    },
    generateChapterMindMap: async () => null,
    generateCombinedMindMap: async () => null,
  }
  return { ai, calls, bookCalls }
}

/** 与 CacheService 同接口的内存替身 */
export function memStore() {
  const m = new Map<string, unknown>()
  return {
    m,
    get: async <T,>(k: string) => (m.has(k) ? (m.get(k) as T) : null),
    set: async (k: string, v: unknown) => {
      m.set(k, v)
      return true
    },
    deleteByPrefix: async (p: string) => {
      let n = 0
      for (const k of [...m.keys()]) if (k.startsWith(p) && m.delete(k)) n++
      return n
    },
  }
}

export function memRevisionBackend(): RevisionBackend & { m: Map<string, RevisionBook> } {
  const m = new Map<string, RevisionBook>()
  return {
    m,
    load: async (k) => m.get(k) ?? null,
    save: async (k, b) => {
      m.set(k, JSON.parse(JSON.stringify(b)))
    },
  }
}
