import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'

const title = '灯塔观测手记'
export const chapters = [
  {
    id: 'tower',
    title: '第一章 灯塔',
    marker: '灯塔值守员用铜铃记下第一次雾讯。',
    body: '入夜以前，值守员先把灯罩上的盐霜擦净，再去库房领取当班需要的灯油。潮声与远处船笛容易混在一起，只有铜铃是塔内约定的信号。每次发出信号，他都会把时刻和风向抄入簿册。交班时，两个人站在窗边对照记录，依次检查灯架和楼梯，让下一班知道哪些器件需要检修。',
  },
  {
    id: 'tide',
    title: '第二章 潮位',
    marker: '潮位观测员把蓝色刻度对准第三块石阶。',
    body: '码头的旧标杆被浪打斜以后，观测员换了一根杉木杆。他每天在相同的位置读数，另外记下过船引起的短时水波。连续几次读数有差异，他就等水面复平后重新测量。水尺下面的石阶常有水草，读完还要清掉缠在刻度上的叶片。从一周的记录里，码头工人找到了搬运重物更方便的时段。',
  },
  {
    id: 'chart',
    title: '第三章 航图',
    marker: '绘图员在航图东角画下一枚银色三角。',
    body: '绘图员把灯塔的方位和潮位簿上的水深记在同一张纸上。不同季节的浅滩边界会移动，他把现场测得的位置用细笔描出，并在图边标明观测月份。船长试航回来后，指出纸上的一处转弯离礁石太近。两人沿着安全水道重测距离，随后把新的航图放在码头办公室供来往船只查阅。',
  },
] as const

export async function makeEpub() {
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
  zip.file('META-INF/container.xml', `<?xml version="1.0"?>
    <container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles>
      <rootfile full-path="content.opf" media-type="application/oebps-package+xml"/>
    </rootfiles></container>`)
  zip.file('content.opf', `<?xml version="1.0" encoding="utf-8"?>
    <package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="book-id">
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
        <dc:title>${title}</dc:title><dc:creator>冒烟测试</dc:creator><dc:language>zh</dc:language>
        <dc:identifier id="book-id">urn:juhua:e2e:watch-log</dc:identifier>
      </metadata>
      <manifest>
        <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
        ${chapters.map(({ id }) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join('')}
      </manifest>
      <spine toc="ncx">${chapters.map(({ id }) => `<itemref idref="${id}"/>`).join('')}</spine>
    </package>`)
  zip.file('toc.ncx', `<?xml version="1.0" encoding="utf-8"?>
    <ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
      <head><meta name="dtb:uid" content="urn:juhua:e2e:watch-log"/></head>
      <docTitle><text>${title}</text></docTitle>
      <navMap>${chapters.map(({ id, title }, i) => `
        <navPoint id="${id}" playOrder="${i + 1}"><navLabel><text>${title}</text></navLabel><content src="${id}.xhtml"/></navPoint>`).join('')}
      </navMap>
    </ncx>`)
  for (const chapter of chapters) {
    zip.file(`${chapter.id}.xhtml`, `<?xml version="1.0" encoding="utf-8"?>
      <html xmlns="http://www.w3.org/1999/xhtml" lang="zh"><head><title>${chapter.title}</title></head>
      <body><h1>${chapter.title}</h1><p>${chapter.marker}</p><p>${chapter.body}</p></body></html>`)
  }

  const bytes = await zip.generateAsync({ type: 'nodebuffer' })
  const directory = await mkdtemp(join(tmpdir(), 'juhua-smoke-'))
  const file = join(directory, `${title}.epub`)
  try {
    await writeFile(file, bytes)
  } catch (error) {
    await unlink(file).catch(() => {})
    await rmdir(directory)
    throw error
  }
  return {
    file,
    dispose: async () => {
      await unlink(file)
      await rmdir(directory)
    },
  }
}
