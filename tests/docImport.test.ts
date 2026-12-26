/**
 * 文档导入（add-document-import）：HTML 正文抽取、DOCX 标题、书名净化、头部引用块、
 * 留存不覆盖、预览净化。转换结果最终都按普通 `.md` 走 splitPlainText。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { htmlToMarkdown, decodeHtml } from '@/services/import/htmlToMarkdown'
import { domToMarkdown } from '@/services/import/domToMarkdown'
import { docxToMarkdown } from '@/services/import/docxToMarkdown'
import { importFromFile, importFromUrl, importKindOf, FetchPageError } from '@/services/import/importDocument'
import {
  alternatePath,
  composeImportedMarkdown,
  importDirOf,
  importPath,
  pickImportTitle,
  resolveImportTarget,
  sanitizeImportTitle,
  saveImported,
  titleFromUrl,
  type ImportSaveIO,
} from '@/services/import/saveImported'
import { splitPlainText } from '@/services/pipeline/plainText'
import { makeDocx } from './fixtures/doc-import/make-docx'

const FIX = resolve(__dirname, 'fixtures/doc-import')
const articleHtml = readFileSync(resolve(FIX, 'article.html'), 'utf8')
const titles = JSON.parse(readFileSync(resolve(FIX, 'titles.json'), 'utf8')) as { cases: { in: string; out: string }[] }

/** jsdom 的 File 不一定带 arrayBuffer：补一个 */
function mkFile(name: string, data: string | ArrayBuffer) {
  const file = new File([data], name)
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data)
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) })
  return file
}

afterEach(() => vi.unstubAllGlobals())

describe('HTML → Markdown', () => {
  it('夹具：只留正文，与 article.expected.md 逐字相同', async () => {
    const doc = await importFromFile(mkFile('article.html', articleHtml))
    expect(doc.title).toBe('合成文章')
    expect(doc.markdown).toBe(readFileSync(resolve(FIX, 'article.expected.md'), 'utf8').replace(/\r\n/g, '\n'))
    // 「分享到某平台」这类短小装饰块 Readability 会保留（夹具里留着它作为已知行为）
    for (const noise of ['导航链接', '侧栏推荐', '评论区', '评论内容', '页脚', 'alert', '示例站点首页', '![']) {
      expect(doc.markdown).not.toContain(noise)
    }
  })

  it('切章：一级标题章含导语与引用块，两个二级标题各一章；井号开头的正文不成章', async () => {
    const doc = await importFromFile(mkFile('article.html', articleHtml))
    const chapters = splitPlainText(doc.markdown, doc.title)
    expect(chapters.map((c) => c.title)).toEqual(['合成文章', '第一节 起点', '第二节 展开'])
    expect(chapters[0].content).toContain('来源：article.html')
  })

  it('同一输入两次转换逐字相同（重新导入命中缓存的前提）', async () => {
    const a = await importFromFile(mkFile('article.html', articleHtml))
    const b = await importFromFile(mkFile('article.html', articleHtml))
    expect(a).toEqual(b)
  })

  it('标题层级规整：h2/h3/h4 → # / ## / ###', () => {
    const md = domToMarkdown('<h2>甲</h2><p>一</p><h3>乙</h3><p>二</p><h4>丙</h4><p>三</p>')
    expect(md).toBe('# 甲\n\n一\n\n## 乙\n\n二\n\n### 丙\n\n三\n')
  })

  it('有序列表、嵌套列表、代码块、表格', () => {
    const md = domToMarkdown('<ol><li>一<ul><li>子</li></ul></li><li>二</li></ol><pre><code># 注释\ncode</code></pre><p>尾段</p>')
    expect(md).toMatch(/^1\.\s+一\n\s+-\s+子\n2\.\s+二/)
    // 围栏里行首的 # 补了空格，纯文本切章不会把代码注释当标题
    expect(md).toContain('```\n # 注释\ncode\n```')
    expect(splitPlainText(md, 'x')).toHaveLength(1)
  })

  it('非 http 链接只留文字（javascript: 不进 Markdown）', () => {
    expect(domToMarkdown('<p><a href="javascript:alert(1)">点我</a> <a href="/rel">相对</a></p>')).toBe('点我 相对\n')
  })

  it('没有 article / main 时按段落密度挑正文', () => {
    const html = `<body><div class="top">顶部链接</div><div id="x"><p>${'正文内容'.repeat(10)}</p><p>${'第二段内容'.repeat(10)}</p></div><div><p>短</p></div></body>`
    const r = htmlToMarkdown(html)
    expect(r.markdown).toContain('正文内容')
    expect(r.markdown).not.toContain('顶部链接')
  })

  it('解码：meta 声明 GBK 与未声明的 GB18030 都能读', () => {
    const gbk = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]) // 「中文」
    const head = new TextEncoder().encode('<meta charset="gbk"><p>')
    const bytes = new Uint8Array([...head, ...gbk])
    expect(decodeHtml(bytes)).toContain('中文')
    expect(decodeHtml(gbk)).toBe('中文')
    expect(decodeHtml(new Uint8Array([...gbk]), 'text/html; charset=gbk')).toBe('中文')
  })
})

describe('预览净化（4.2）', () => {
  it('onerror 与 <script> 不进入转换结果，预览以纯文本渲染', () => {
    const r = htmlToMarkdown('<article><h1>t</h1><p>正文<img src=x onerror="alert(1)"></p><script>alert(2)</script></article>')
    expect(r.markdown).not.toMatch(/onerror|alert|<script/i)
    const pre = document.createElement('pre')
    pre.textContent = r.markdown
    expect(pre.querySelector('script, img')).toBeNull()
  })
})

describe('DOCX', () => {
  it('3 个「标题 1」→ 3 个一级标题、切 3 章，章名逐字相同；修订删除文字不出现', async () => {
    const buf = await makeDocx(
      [
        { text: '第一章 开端', kind: 'h1' },
        { text: '开端的正文。' },
        { text: '第二章 发展', kind: 'h1' },
        { text: '列表项甲', kind: 'li' },
        { text: '列表项乙', kind: 'li' },
        { text: '第三章 结局', kind: 'h1' },
        { text: '结局的正文。' },
      ],
      { title: '合成文档', creator: '测试作者乙' }
    )
    const r = await docxToMarkdown(buf)
    expect(r.title).toBe('合成文档')
    expect(r.author).toBe('测试作者乙')
    expect(r.markdown.match(/^# /gm)).toHaveLength(3)
    expect(r.markdown).toMatch(/^-\s+列表项甲\n-\s+列表项乙$/m)
    expect(r.markdown).not.toContain('已删除的修订')
    const chapters = splitPlainText(r.markdown, r.title)
    expect(chapters.map((c) => c.title)).toEqual(['第一章 开端', '第二章 发展', '第三章 结局'])
  })

  it('经 importFromFile：书名取文档属性，作者写进第一章引用块；缺属性时用文件名', async () => {
    const buf = await makeDocx([{ text: '甲', kind: 'h1' }, { text: '正文' }], { creator: '某人' })
    const doc = await importFromFile(mkFile('报告 v2.docx', buf))
    expect(doc.title).toBe('报告 v2')
    expect(doc.markdown).toBe('# 甲\n\n> 作者：某人\n> 来源：报告 v2.docx\n\n正文\n')
  })

  it('损坏的 DOCX 给出明确错误', async () => {
    await expect(docxToMarkdown(new TextEncoder().encode('not a zip').buffer as ArrayBuffer)).rejects.toThrow(/DOCX/)
  })
})

describe('格式判断', () => {
  it.each([
    ['a.html', 'html'],
    ['a.HTM', 'html'],
    ['a．docx', 'docx'],
    ['a.doc', null],
    ['a.mobi', null],
    ['a.azw3', null],
  ])('%s → %s', (name, kind) => {
    expect(importKindOf(name)).toBe(kind)
  })
  it('不支持的格式不发起转换', async () => {
    await expect(importFromFile(mkFile('a.doc', 'x'))).rejects.toThrow('unsupported')
  })
})

describe('书名与头部', () => {
  it.each(titles.cases)('净化 %#', ({ in: input, out }) => {
    expect(sanitizeImportTitle(input)).toBe(out)
  })
  it('兜底：抽取标题 → 文件名 / 网址最后一段 → untitled', () => {
    expect(pickImportTitle('', 'stem')).toBe('stem')
    expect(pickImportTitle('...', '')).toBe('untitled')
    expect(titleFromUrl('https://example.com/post/%E4%B8%AD%E6%96%87.html')).toBe('中文')
    expect(titleFromUrl('https://example.com/')).toBe('example.com')
  })
  it('作者与来源写在头部，不含时间；文件名不含作者', () => {
    const md = composeImportedMarkdown('正文', { author: '张三', source: 'https://example.com/post/1' })
    expect(md).toBe('> 作者：张三\n> 来源：https://example.com/post/1\n\n正文\n')
    expect(md).not.toMatch(/\d{4}-\d{2}-\d{2}|导入时间/)
  })
})

describe('网页导入（mock /api/fetch-page）', () => {
  it('来源写用户输入的网址，标题来自正文', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(articleHtml, { headers: { 'content-type': 'text/html; charset=utf-8', 'x-final-url': 'https://example.com/b' } })
    )
    vi.stubGlobal('fetch', fetchMock)
    const doc = await importFromUrl('https://example.com/a')
    expect(fetchMock).toHaveBeenCalledWith('/api/fetch-page', expect.objectContaining({ method: 'POST', body: JSON.stringify({ url: 'https://example.com/a' }) }))
    expect(doc.title).toBe('合成文章')
    expect(doc.markdown).toContain('> 来源：https://example.com/a')
  })
  it('415 → FetchPageError(not_html)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'not_html' }), { status: 415 })))
    await expect(importFromUrl('https://example.com/a.pdf')).rejects.toMatchObject({ code: 'not_html', status: 415 })
    expect(new FetchPageError('x', 400)).toBeInstanceOf(Error)
  })
})

describe('抓取错误文案', () => {
  it('/api/fetch-page 会返回的每个错误码都有中英文案', () => {
    const code = ['../functions/api/fetch-page.js', '../functions/_lib/pageGuard.js', '../functions/_lib/rateLimit.js']
      .map((p) => readFileSync(resolve(__dirname, p), 'utf8'))
      .join('\n')
    const codes = new Set([...code.matchAll(/(?:fail\(|error: )'([a-z_]+)'/g)].map((m) => m[1]))
    for (const c of ['rate_limited', 'bad_redirect', 'origin_not_allowed', 'invalid_request', 'method_not_allowed', 'not_html']) expect(codes.has(c), c).toBe(true)
    for (const lang of ['zh', 'en']) {
      const msgs = JSON.parse(readFileSync(resolve(__dirname, `../src/i18n/locales/${lang}.json`), 'utf8')).docImport.fetchError as Record<string, string>
      expect([...codes].filter((c) => !msgs[c]), lang).toEqual([])
    }
  })
})

describe('留存', () => {
  function memIO(existing: string[] = [], opts: { unknown?: boolean; fail?: boolean } = {}) {
    const files = new Map<string, string>(existing.map((p) => [p, 'old']))
    const io: ImportSaveIO = {
      listNames: async dir => opts.unknown ? null : new Set([...files.keys()].filter(path => path.startsWith(dir + '/')).map(path => path.slice(dir.length + 1).toLowerCase())),
      exists: async (p) => (opts.unknown ? 'unknown' : files.has(p) ? 'exists' : 'missing'),
      create: async (p, data) => {
        if (opts.fail) return { error: '503' }
        if (files.has(p)) return 'conflict'
        files.set(p, new TextDecoder().decode(data))
        return 'ok'
      },
    }
    return { io, files }
  }
  it('书目录：浏览根优先，未设或为根时用同步目录', () => {
    expect(importDirOf({ syncPath: '/fastReader', browsePath: '/EBook/' })).toBe('/EBook')
    expect(importDirOf({ syncPath: '/fastReader', browsePath: '/' })).toBe('/fastReader')
    expect(importPath('/EBook/', '人工智能简史')).toBe('/EBook/人工智能简史.md')
  })
  it('写入成功', async () => {
    const { io, files } = memIO()
    expect(await saveImported(io, '/EBook/a.md', '正文')).toEqual({ kind: 'saved', path: '/EBook/a.md' })
    expect(files.get('/EBook/a.md')).toBe('正文')
  })
  it('同名已存在：返回冲突，原文件不变；另存为 (2)', async () => {
    const { io, files } = memIO(['/EBook/人工智能简史.md'])
    expect(await saveImported(io, '/EBook/人工智能简史.md', '新')).toEqual({ kind: 'conflict', path: '/EBook/人工智能简史.md' })
    expect(files.get('/EBook/人工智能简史.md')).toBe('old')
    expect(await alternatePath(io, '/EBook', '人工智能简史')).toBe('/EBook/人工智能简史 (2).md')
  })
  it('与已有 .epub/.pdf/.txt 同主干：强制改名为「标题（网页）」，改名后仍冲突再加序号', async () => {
    const { io } = memIO(['/EBook/人工智能简史.epub'])
    expect(await resolveImportTarget(io, '/EBook', '人工智能简史', '（网页）')).toEqual({ kind: 'ok', stem: '人工智能简史（网页）', renamed: true })
    const both = memIO(['/EBook/甲.pdf', '/EBook/甲（导入）.txt']).io
    expect(await resolveImportTarget(both, '/EBook', '甲', '（导入）')).toEqual({ kind: 'ok', stem: '甲（导入） (2)', renamed: true })
  })
  it('只有同名 .md：交给界面询问；都没有：原名写入', async () => {
    expect(await resolveImportTarget(memIO(['/EBook/乙.md']).io, '/EBook', '乙', '（网页）')).toEqual({ kind: 'md-exists', stem: '乙' })
    expect(await resolveImportTarget(memIO().io, '/EBook', '丙', '（网页）')).toEqual({ kind: 'ok', stem: '丙', renamed: false })
  })
  it('书目录查不清（unknown）：不写，返回 unknown', async () => {
    const { io, files } = memIO([], { unknown: true })
    expect(await resolveImportTarget(io, '/EBook', '丁', '（网页）')).toEqual({ kind: 'unknown' })
    expect(files.size).toBe(0)
  })
  it('另存为的序号也避开其它扩展名的同主干书', async () => {
    const { io } = memIO(['/EBook/戊.md', '/EBook/戊 (2).epub'])
    expect(await alternatePath(io, '/EBook', '戊')).toBe('/EBook/戊 (3).md')
  })
  it('存在性查不清时不给另存路径；写入失败如实返回', async () => {
    expect(await alternatePath(memIO([], { unknown: true }).io, '/d', 'x')).toBeNull()
    expect(await saveImported(memIO([], { fail: true }).io, '/d/x.md', 'y')).toEqual({ kind: 'failed', error: '503' })
  })
})
