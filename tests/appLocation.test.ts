import { afterEach, describe, expect, it } from 'vitest'
import { addressChapter, formatLocation, parseLocation, recallBook, rememberBook } from '@/lib/appLocation'

describe('应用地址与会话定位', () => {
  afterEach(() => {
    history.replaceState(null, '', '/')
    sessionStorage.clear()
  })
  it.each(['#/library', '#/setup', '#/list/l_13-2', '#/book/abc123?ch=7&tab=notes'])('往返 %s', hash => {
    expect(formatLocation(parseLocation(hash)!)).toBe(hash)
  })
  it.each(['#/other', '#/list/%zz', '#/list/%2F', '#/list/..', '#/book/', '#/book/%E0%A4%A',
    '#/book/a?ch=-1', '#/book/a?ch=0', '#/book/a?ch=1&ch=2', '#/book/a?tab=__proto__',
    '#/book/a?ch=1e2', '#/book/a?ch=99999999999999999', '#/book/a?file=private'])('拒绝 %s', hash => {
    expect(parseLocation(hash)).toBeNull()
  })
  it('同名不同目录分开定位，地址无路径或文件名，新会话不猜测', () => {
    const locator = { name: '隐私.epub', summary: '隐私-完整摘要.md', target: 'dav', path: '/one/隐私.epub', catalogId: 'bk_1234' }
    const id = rememberBook(locator)
    const other = rememberBook({ ...locator, path: '/two/隐私.epub' })
    expect(id).not.toBe(other)
    expect(recallBook(id)).toEqual(locator)
    expect(formatLocation({ view: 'book', id })).toMatch(/^#\/book\/[a-z0-9]+$/)
    sessionStorage.clear()
    expect(recallBook(id)).toBeNull()
  })
  it('地址定位仅在恢复时优先于断点，越界回第一章', () => {
    const chapters = [{ id: 'one' }, { id: 'two' }]
    history.replaceState({}, '', '#/book/a?ch=2')
    expect(addressChapter(chapters)).toBeUndefined()
    history.replaceState({ restore: true }, '', '#/book/a?ch=2')
    expect(addressChapter(chapters)).toBe('two')
    expect(addressChapter(chapters.slice(0, 1))).toBe('one')
  })
})
