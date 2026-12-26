/** 只认明确拒绝图片输入的请求错误，权限、大小和编码错误仍可按页重试。 */
export function isImageUnsupportedError(error: unknown): boolean {
  const e = error as { status?: number; message?: string; imageInputUnsupported?: boolean }
  const msg = String(e?.message ?? error)
  const status = e?.status ?? Number(msg.match(/\b[45]\d\d\b/)?.[0])
  if (![400, 415, 422].includes(status)) return false
  if (e?.imageInputUnsupported === true) return true
  if (/format|mime|media type|encoding|permission|access denied|too large|size limit|格式|编码|权限|过大|尺寸/i.test(msg)) return false
  return /\b(?:does not|doesn't|cannot|can't|do not|don't)\s+(?:support|accept)\s+(?:input\s+)?(?:images?|vision|multi-?modal)\b/i.test(msg)
    || /\b(?:images?|image_url|vision|multi-?modal)(?: inputs?)?\s+(?:(?:is|are)\s+)?(?:not supported|unsupported|not accepted|only supported (?:by|for))\b/i.test(msg)
    || /(?:不支持|不接受|无法接收)(?:输入|处理)?(?:图片|图像|视觉|多模态)|(?:图片|图像|视觉|多模态)(?:输入)?(?:暂不支持|不受支持)/.test(msg)
}

/** 脱敏前只读错误消息。不要匹配 JSON 中可能回显的用户请求，也不把正文挂到异常上。 */
export function rejectsImageInput(status: number, body: string): boolean {
  if (![400, 415, 422].includes(status)) return false
  let message: unknown = body
  try {
    const data = JSON.parse(body)
    message = data?.error?.message ?? data?.message ?? data?.error
  } catch {
    // 兼容只返回纯文本错误的上游。
  }
  return typeof message === 'string' && isImageUnsupportedError({ status, message })
}
