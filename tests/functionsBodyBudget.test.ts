// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  readBoundedBytes, readBoundedJson, readBoundedText, streamWithReadTimeout,
} from '../functions/_lib/bodyBudget.js'

function message(chunks: Uint8Array[], length?: string) {
  const cancel = vi.fn()
  let read = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (read === chunks.length) controller.close()
      else controller.enqueue(chunks[read++])
    },
    cancel,
  }, { highWaterMark: 0 })
  const headers = new Headers(length === undefined ? {} : { 'Content-Length': length })
  return { body, headers, cancel, reads: () => read }
}

afterEach(() => vi.useRealTimers())

describe('Functions 正文字节预算', () => {
  it('跨块读取 UTF-8，按字节判定并允许恰好等于上限', async () => {
    const payload = new TextEncoder().encode('{"text":"汉🙂字"}')
    const chunks = Array.from(payload, (byte) => Uint8Array.of(byte))
    const input = message(chunks, String(payload.byteLength))
    expect(await readBoundedJson(input, payload.byteLength)).toEqual({ text: '汉🙂字' })
    expect(input.cancel).not.toHaveBeenCalled()
    expect(input.body.locked).toBe(false)
    await expect(readBoundedText(message(chunks), payload.byteLength - 1))
      .rejects.toMatchObject({ status: 413, code: 'payload_too_large' })
  })

  it.each([undefined, '1'])('缺少或偏小声明 (%s) 仍按实际字节中止', async (length) => {
    const input = message(Array.from({ length: 6 }, () => new Uint8Array(3)), length)
    await expect(readBoundedBytes(input, 6)).rejects.toMatchObject({ status: 413, code: 'payload_too_large' })
    expect(input.cancel).toHaveBeenCalledWith(expect.objectContaining({ status: 413 }))
    expect(input.reads()).toBe(3)
    expect(input.body.locked).toBe(false)
  })

  it.each(['', '-1', 'NaN', '4.0', '+2', '1, 1'])('拒绝非法声明 %j 并取消源流', async (length) => {
    const input = message([new Uint8Array(1)], length)
    await expect(readBoundedBytes(input, 4)).rejects.toMatchObject({ status: 400, code: 'invalid_content_length' })
    expect(input.cancel).toHaveBeenCalledTimes(1)
    expect(input.reads()).toBe(0)
  })

  it('有效但超大的十进制声明不读流，并区分上游错误', async () => {
    const input = message([new Uint8Array(1)], '9'.repeat(400))
    await expect(readBoundedBytes(input, 6, { upstream: true }))
      .rejects.toMatchObject({ status: 502, code: 'upstream_response_too_large' })
    expect(input.reads()).toBe(0)
    expect(input.cancel).toHaveBeenCalledTimes(1)
  })

  it.each([[false, 408, 'request_timeout'], [true, 504, 'upstream_timeout']] as const)(
    '读取超时取消挂起的流，上游=%s', async (upstream, status, code) => {
      vi.useFakeTimers()
      const cancel = vi.fn(() => new Promise<void>(() => {}))
      const body = new ReadableStream<Uint8Array>({ cancel })
      const pending = readBoundedBytes({ body, headers: new Headers() }, 4, { upstream, timeoutMs: 50 })
      const rejected = expect(pending).rejects.toMatchObject({ status, code })
      await vi.advanceTimersByTimeAsync(51)
      await rejected
      expect(cancel).toHaveBeenCalledWith(expect.objectContaining({ status, code }))
      expect(body.locked).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    })

  it.each([[25, 100, true], [50, 30, false]] as const)(
    '代理响应流的空闲/总时限会中止上游', async (idleMs, totalMs, pull) => {
      vi.useFakeTimers()
      const cancel = vi.fn()
      const source = new ReadableStream({ cancel })
      const upstream = new AbortController()
      const reader = streamWithReadTimeout(source, upstream, { idleMs, totalMs })!.getReader()
      const rejected = expect(pull ? reader.read() : reader.closed).rejects.toMatchObject({ status: 504, code: 'upstream_timeout' })
      await vi.advanceTimersByTimeAsync(Math.min(idleMs, totalMs) + 1)
      await rejected
      expect(cancel).toHaveBeenCalledTimes(1)
      expect(upstream.signal.aborted).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    })
})
