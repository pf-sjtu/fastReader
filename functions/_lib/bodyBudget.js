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
  })
}

/** 下游逐块拉取，只有等待上游数据时才计算空闲时间。 */
export function streamWithReadTimeout(body, upstream, { idleMs, totalMs }) {
  if (!body) return null
  const reader = body.getReader()
  let idleTimer
  let totalTimer
  let finished = false

  function finish(reason, cancel = false) {
    if (finished) return
    finished = true
    clearTimeout(idleTimer)
    clearTimeout(totalTimer)
    if (cancel) {
      cancelBody(reader, reason)
      upstream.abort(reason)
    }
    reader.releaseLock()
  }

  return new ReadableStream({
    start(controller) {
      totalTimer = setTimeout(() => {
        const error = bodyTimeout(true)
        controller.error(error)
        finish(error, true)
      }, totalMs)
    },
    async pull(controller) {
      idleTimer = setTimeout(() => {
        const error = bodyTimeout(true)
        controller.error(error)
        finish(error, true)
      }, idleMs)
      try {
        const { done, value } = await reader.read()
        if (finished) return
        if (done) {
          controller.close()
          finish()
        } else {
          controller.enqueue(value)
        }
      } catch (error) {
        if (finished) return
        controller.error(error)
        finish(error, true)
      } finally {
        clearTimeout(idleTimer)
      }
    },
    cancel(reason) {
      finish(reason, true)
    },
  }, { highWaterMark: 0 })
}
