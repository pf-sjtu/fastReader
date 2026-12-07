const KiB = 1024
const MiB = 1024 * KiB

export const BODY_LIMITS = Object.freeze({
  auth: 16 * KiB,
  statePut: 2 * MiB,
  stateAppend: 512 * KiB,
  coversDelete: 16 * KiB,
  modelProbe: 32 * KiB,
  modelList: 2 * MiB,
  catalogLookup: 128 * KiB,
  catalogSource: 16 * MiB,
  catalogCache: 4 * MiB,
  ai: 20 * MiB,
  davPut: 50 * MiB,
  davPropfind: 64 * KiB,
  pageRequest: 4 * KiB,
  pageResponse: 5 * MiB,
  dnsResponse: 64 * KiB,
})

export const REQUEST_READ_MS = 15_000

export class BodyBudgetError extends Error {
  constructor(code, status) {
    super(code)
    this.name = 'BodyBudgetError'
    this.code = code
    this.status = status
  }
}

function tooLarge(upstream) {
  return upstream
    ? new BodyBudgetError('upstream_response_too_large', 502)
    : new BodyBudgetError('payload_too_large', 413)
}

function invalidLength(upstream) {
  return upstream
    ? new BodyBudgetError('upstream_invalid_content_length', 502)
    : new BodyBudgetError('invalid_content_length', 400)
}

export function bodyTimeout(upstream = false) {
  return upstream
    ? new BodyBudgetError('upstream_timeout', 504)
    : new BodyBudgetError('request_timeout', 408)
}

// 取消可能等到对端收尾，错误响应无需等这个 Promise。
export function cancelBody(body, reason) {
  void body?.cancel(reason).catch(() => {})
}

export function checkDeclaredLength(message, limit, upstream = false) {
  const raw = message.headers.get('Content-Length')
  if (raw === null) return null
  if (!/^\d+$/.test(raw)) {
    const error = invalidLength(upstream)
    cancelBody(message.body, error)
    throw error
  }
  const length = Number(raw)
  if (length > limit) {
    const error = tooLarge(upstream)
    cancelBody(message.body, error)
    throw error
  }
  return length
}

/** 与 signal 赛跑，连底层尚未返回首块的流也可及时结束。 */
export function raceWithAbort(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
}

export async function readBoundedBytes(message, limit, {
  upstream = false, timeoutMs = REQUEST_READ_MS, signal,
} = {}) {
  checkDeclaredLength(message, limit, upstream)
  let bytes = new Uint8Array(0)
  if (!message.body) return bytes

  const reader = message.body.getReader()
  const controller = new AbortController()
  const abort = () => controller.abort(signal.reason ?? bodyTimeout(upstream))
  if (signal?.aborted) abort()
  else signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => controller.abort(bodyTimeout(upstream)), timeoutMs)
  let total = 0
  try {
    for (;;) {
      controller.signal.throwIfAborted()
      const { done, value } = await raceWithAbort(reader.read(), controller.signal)
      if (done) return bytes.subarray(0, total)
      const next = total + value.byteLength
      if (next > limit) throw tooLarge(upstream)
      if (next > bytes.byteLength) {
        const capacity = Math.min(limit, Math.max(next, bytes.byteLength * 2, 16 * KiB))
        const buffer = new Uint8Array(capacity)
        buffer.set(bytes.subarray(0, total))
        bytes = buffer
      }
      bytes.set(value, total)
      total = next
    }
  } catch (error) {
    cancelBody(reader, error)
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    reader.releaseLock()
  }
}

export async function readBoundedText(message, limit, options) {
  return new TextDecoder().decode(await readBoundedBytes(message, limit, options))
}

export async function readBoundedJson(message, limit, options) {
  return JSON.parse(await readBoundedText(message, limit, options))
}

export function createByteCountingTransform(limit, expectedLength, onError) {
  let total = 0
  const fail = (controller, error) => {
    // HTTP 错误由调用方返回，传输层收到标准中止信号。
    onError(error)
    controller.error(new DOMException('Upload aborted', 'AbortError'))
  }
  return new TransformStream({
    transform(chunk, controller) {
      total += chunk.byteLength
      if (total > limit) return fail(controller, tooLarge(false))
      if (expectedLength !== null && total > expectedLength) return fail(controller, invalidLength(false))
      controller.enqueue(chunk)
    },
    flush(controller) {
      if (expectedLength !== null && total !== expectedLength) fail(controller, invalidLength(false))
    },
  }, { highWaterMark: 0 }, { highWaterMark: 0 })
}

const PROXY_TIMEOUT_SSE = new TextEncoder().encode('\n\nevent: juhua_proxy_error\ndata: {"error":"upstream_timeout"}\n\n')
const PROXY_LINE_TOO_LONG_SSE = new TextEncoder().encode('\n\nevent: juhua_proxy_error\ndata: {"error":"upstream_line_too_long"}\n\n')
const SSE_HEARTBEAT = new TextEncoder().encode(': keepalive\n')
const SSE_HEARTBEAT_MS = 2_000
const SSE_LINE_BUFFER_LIMIT = 2 * MiB
const EMPTY_BYTES = new Uint8Array(0)

function concatBytes(a, b) {
  if (!a.byteLength) return b
  if (!b.byteLength) return a
  const out = new Uint8Array(a.byteLength + b.byteLength)
  out.set(a, 0)
  out.set(b, a.byteLength)
  return out
}

/** 下游逐块拉取，只有等待上游数据时才计算空闲时间；客户端断开或 SSE 心跳探测断连后立即中止上游。 */
export function streamWithReadTimeout(body, upstream, {
  idleMs, totalMs, sse = false, clientSignal, heartbeatMs = SSE_HEARTBEAT_MS,
} = {}) {
  if (!body) return null
  const reader = body.getReader()
  let idleTimer
  let totalTimer
  let heartbeatTimer
  let finished = false
  let pendingLine = EMPTY_BYTES
  let streamController = null

  function finish(reason, cancel = false) {
    if (finished) return
    finished = true
    clearTimeout(idleTimer)
    clearTimeout(totalTimer)
    clearInterval(heartbeatTimer)
    pendingLine = EMPTY_BYTES
    clientSignal?.removeEventListener?.('abort', onClientAbort)
    if (cancel) {
      cancelBody(reader, reason)
      upstream.abort(reason)
    }
    try {
      reader.releaseLock()
    } catch {
      // 已被取消释放
    }
  }

  function failTimeout(controller) {
    if (finished) return
    const error = bodyTimeout(true)
    // workerd 在 HTTP 响应头提交后可能把 controller.error 降成连接 EOF；
    // SSE 模式下写入显式代理错误帧后正常关闭，确保错误帧可靠送达并由客户端解析器抛错重试。
    if (sse) {
      try {
        controller.enqueue(PROXY_TIMEOUT_SSE)
        controller.close()
      } catch {
        /* 下游已关闭 */
      }
    } else {
      try { controller.error(error) } catch { /* 下游已关闭 */ }
    }
    finish(error, true)
  }

  function onClientAbort() {
    const reason = clientSignal?.reason ?? new DOMException('Client disconnected', 'AbortError')
    if (streamController) {
      try { streamController.error(reason) } catch { /* 下游已关闭 */ }
    }
    finish(reason, true)
  }

  if (clientSignal) {
    if (clientSignal.aborted) {
      onClientAbort()
    } else {
      clientSignal.addEventListener('abort', onClientAbort, { once: true })
    }
  }

  return new ReadableStream({
    start(controller) {
      streamController = controller
      if (finished) {
        try { controller.error(clientSignal?.reason ?? new DOMException('Client disconnected', 'AbortError')) } catch { /* ignore */ }
        return
      }
      totalTimer = setTimeout(() => failTimeout(controller), totalMs)
    },
    async pull(controller) {
      while (!finished) {
        idleTimer = setTimeout(() => failTimeout(controller), idleMs)
        // workerd 在请求体读完后等待静默上游期间不会仅凭 TCP FIN 立刻取消流；
        // SSE 下有界缓存未完成行，确保已转发下游停在行边界，使心跳探测在半行静默时也能触发 cancel 并中止上游。
        if (sse && heartbeatMs > 0) {
          heartbeatTimer = setInterval(() => {
            if (finished) return
            try {
              controller.enqueue(SSE_HEARTBEAT)
            } catch (error) {
              finish(error, true)
            }
          }, heartbeatMs)
        }
        try {
          const { done, value } = await reader.read()
          if (finished) return
          if (done) {
            if (pendingLine.byteLength > 0) {
              const tail = pendingLine
              pendingLine = EMPTY_BYTES
              controller.enqueue(tail)
            }
            controller.close()
            finish()
            return
          }
          if (!sse) {
            controller.enqueue(value)
            return
          }
          if (!value?.byteLength) continue
          const lastNl = value.lastIndexOf(0x0a)
          if (lastNl !== -1) {
            if (pendingLine.byteLength + lastNl + 1 > SSE_LINE_BUFFER_LIMIT) {
              const error = new BodyBudgetError('upstream_line_too_long', 502)
              try {
                controller.enqueue(PROXY_LINE_TOO_LONG_SSE)
                controller.close()
              } catch { /* 下游已关闭 */ }
              finish(error, true)
              return
            }
            const complete = concatBytes(pendingLine, value.subarray(0, lastNl + 1))
            const trailing = value.slice(lastNl + 1)
            if (trailing.byteLength > SSE_LINE_BUFFER_LIMIT) {
              controller.enqueue(complete)
              const error = new BodyBudgetError('upstream_line_too_long', 502)
              try {
                controller.enqueue(PROXY_LINE_TOO_LONG_SSE)
                controller.close()
              } catch { /* 下游已关闭 */ }
              finish(error, true)
              return
            }
            pendingLine = trailing
            controller.enqueue(complete)
            return
          }
          if (pendingLine.byteLength + value.byteLength <= SSE_LINE_BUFFER_LIMIT) {
            pendingLine = concatBytes(pendingLine, value)
            continue
          }
          // 超出单行协议上限：在最后一个完整行边界写入显式错误帧并中止上游，绝不提交半行停用心跳。
          const error = new BodyBudgetError('upstream_line_too_long', 502)
          try {
            controller.enqueue(PROXY_LINE_TOO_LONG_SSE)
            controller.close()
          } catch { /* 下游已关闭 */ }
          finish(error, true)
          return
        } catch (error) {
          if (finished) return
          controller.error(error)
          finish(error, true)
          return
        } finally {
          clearTimeout(idleTimer)
          clearInterval(heartbeatTimer)
        }
      }
    },
    cancel(reason) {
      finish(reason, true)
    },
  }, { highWaterMark: 0 })
}
