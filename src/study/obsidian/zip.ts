/**
 * 打包：jszip 只在这里动态加载，不进首屏代码。zip 内文件名按 UTF-8 写（jszip 对非 ASCII 名自动置位
 * 通用标志第 11 位），Windows 资源管理器解压中文不乱码。
 */
import type { VaultFile } from './types'

export async function zipVault(files: readonly VaultFile[]): Promise<Uint8Array> {
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  for (const f of files) zip.file(f.path, f.text)
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}
