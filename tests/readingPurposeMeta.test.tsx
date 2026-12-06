import { describe, it, expect, vi } from 'vitest'
import { renderToString } from 'react-dom/server'
import {
  formatAsHTMLComment,
  generateMetadata,
  parseMetadataFromContent,
} from '../src/services/metadataFormatter'
import { ReadingPurposePicker } from '../src/components/sections/ReadingPurposePicker'
import { useReadingPurposeStore } from '../src/stores/readingPurposeStore'

const info = {
  fileName: 'a.epub',
  model: 'm',
  chapterDetectionMode: 'normal',
  selectedChapters: [1],
  chapterCount: 1,
  originalCharCount: 10,
  processedCharCount: 5,
}

describe('阅读目的写入处理元数据（2.3）', () => {
  it('选了目的：写入头部注释并可解析回来', () => {
    const md = generateMetadata({ ...info, readingPurpose: 'action' })
    const comment = formatAsHTMLComment(md)
    expect(comment).toContain('readingPurpose: action')
    expect(parseMetadataFromContent(`${comment}\n\n正文`)?.readingPurpose).toBe('action')
  })

  it('不指定：文件头与以前逐字一致（不出现该行）', () => {
    for (const p of [undefined, 'none']) {
      const comment = formatAsHTMLComment(generateMetadata({ ...info, readingPurpose: p }))
      expect(comment).not.toContain('readingPurpose')
      expect(parseMetadataFromContent(comment)?.readingPurpose).toBeUndefined()
    }
  })
})

describe('ReadingPurposePicker / store', () => {
  it('默认不指定；store 记录选择与当前结果的目的', () => {
    expect(useReadingPurposeStore.getState().purpose).toBe('none')
    useReadingPurposeStore.getState().setPurpose('critique')
    expect(useReadingPurposeStore.getState().purpose).toBe('critique')
    useReadingPurposeStore.getState().setPurpose('none')
  })

  it('渲染选择器并显示当前值对应的说明', () => {
    const html = renderToString(<ReadingPurposePicker value="skim" onChange={vi.fn()} />)
    expect(html).toContain('id="reading-purpose"')
    expect(html).toContain('readingPurpose.desc.skim') // 键尚未并入语言包时回显键名
    expect(renderToString(<ReadingPurposePicker value="none" onChange={vi.fn()} />)).toContain('readingPurpose.hint')
  })
})
