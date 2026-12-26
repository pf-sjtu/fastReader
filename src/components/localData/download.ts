import { encodeBackup, labels, parts, type Backup } from '@/services/localData/format'

export async function downloadBackup(data: Backup) {
  const { bytes, manifest } = await encodeBackup(data)
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }))
  link.href = url
  link.download = '咀华-用户数据-' + manifest.exportedAt.replace(/:/g, '-') + '.zip'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return parts.map(part => labels[part] + ' ' + manifest.sections[part].count).join(' · ')
}
