/**
 * 原文章内容哈希：「标题 + 正文」的同步 64 位哈希（cyrb53 双种子，16 位十六进制）。
 *
 * 为什么不用章节缓存键里的 SHA-256：那是异步的，而旁路构建（buildMetaSidecar）是同步纯函数、
 * 三处调用方都不 await。这里只用于「识别原文是否变过」，不是安全用途，碰撞概率可忽略。
 */
function cyrb53(str: string, seed: number): number {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}

/** 章节内容哈希：空白折叠后计算，对提取时的空白差异不敏感 */
export function chapterHash(title: string, content: string): string {
  const s = `${title.replace(/\s+/g, ' ').trim()}\n${content.replace(/\s+/g, ' ').trim()}`
  return cyrb53(s, 0).toString(16).padStart(14, '0') + cyrb53(s, 1).toString(16).padStart(14, '0')
}
