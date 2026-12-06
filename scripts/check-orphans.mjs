import { execFileSync } from 'node:child_process'
import { globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))

// 只有确需留在 src/ 且生产构建无法列出的模块才能登记，逐条写明用途。
const EXEMPT = {
  'src/charts/index.ts': '图表组件和解析接口的再导出，供工作台和结果页引用',
  'src/components/app/types.ts': '配置和结果视图共用 BookProcessing 类型',
  'src/services/ai/index.ts': '单书、批量和问书共用的 AIService 再导出',
  'src/services/ai/types.ts': '各服务商、流水线与流式问书的请求类型',
  'src/services/artifacts/index.ts': '笔记、学习、OCR 共用的产物信封与 I/O 再导出',
  'src/services/epub/index.ts': 'EPUB 处理器引用的工具函数再导出',
  'src/services/epub/types.ts': 'EPUB 处理器引用的章节和目录类型',
  'src/services/pdf/types.ts': 'PDF 处理器与拆分子模块共用的章节和目录类型',
  'src/services/webdav/types.ts': 'WebDAV 操作、书库与跨书索引的共享类型',
  'src/study/obsidian/index.ts': 'Obsidian 导出入口引用的构建与打包再导出',
  'src/study/pack/index.ts': '学习包与图片导出入口引用的再导出',
  'src/study/studyStoreTypes.ts': '速读、自测与问书 store 及其同步模块共用的状态类型',
  'src/types/batch.ts': '批处理引擎的结果、回调与状态类型',
  'src/types/book.ts': '摘要、原文与导出链路的书籍结果类型',
  'src/types/chapter.ts': 'PDF、EPUB、纯文本共用的章节类型',
  'src/utils/index.ts': '应用入口引用的界面工具函数再导出',
}

function sourcePath(id) {
  const path = id.split('?', 1)[0]
  return relative(root, resolve(root, path)).replaceAll('\\', '/')
}

async function checkOrphans() {
  const temp = mkdtempSync(join(tmpdir(), 'juhua-module-graph-'))
  const frontPath = join(temp, 'vite.json')
  const functionsPath = join(temp, 'functions.json')
  try {
    process.env.JUHUA_MODULE_GRAPH = frontPath
    const { build } = await import('vite')
    await build({ root, logLevel: 'warn' })
    execFileSync(process.execPath, ['scripts/check-functions-build.mjs'], {
      cwd: root,
      env: { ...process.env, JUHUA_FUNCTIONS_METAFILE: functionsPath },
      stdio: 'inherit',
    })

    const front = JSON.parse(readFileSync(frontPath, 'utf8'))
    const functions = JSON.parse(readFileSync(functionsPath, 'utf8'))
    const reachable = new Set([...front, ...Object.keys(functions.inputs)].map(sourcePath))
    const orphans = globSync('src/**/*.{ts,tsx}', { cwd: root })
      .map(sourcePath)
      .filter((file) => !file.endsWith('.d.ts') && !file.startsWith('src/cli/') && !reachable.has(file))
      .sort()
    const missing = orphans.filter((file) => !Object.hasOwn(EXEMPT, file))
    const stale = Object.keys(EXEMPT).filter((file) => !orphans.includes(file))
    for (const file of missing) console.error(`生产构建未引用: ${file}`)
    for (const file of stale) console.error(`请移除已失效的孤儿例外: ${file}`)
    if (missing.length || stale.length) return 1
    console.log(`孤儿检测通过，已登记例外 ${orphans.length} 项`)
    return 0
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

process.exitCode = await checkOrphans()
