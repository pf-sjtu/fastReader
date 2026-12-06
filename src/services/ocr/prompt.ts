/** 识别提示词与其哈希（哈希进入页键：改提示词不会误用旧结果） */
import ocrPagePrompt from '../prompts/config/ocr-page.md?raw'
import { sha256Hex } from '@/services/pipeline/cacheKeys'

// 统一换行：Windows 检出可能带 CRLF，哈希必须跨设备一致，否则换设备会重新付费
export const OCR_PROMPT: string = ocrPagePrompt.replace(/\r\n?/g, '\n').trim()

let hash: Promise<string> | null = null
export const ocrPromptHash = (): Promise<string> => (hash ??= sha256Hex(OCR_PROMPT).then((h) => h.slice(0, 16)))
