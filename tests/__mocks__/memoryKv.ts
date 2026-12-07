/**
 * 内存版 KV：模拟 Cloudflare Workers KV 的最小接口（get / put / delete）。
 * 只实现测试需要的语义：按 key 存字符串、expirationTtl 忽略。
 */
export interface MemoryKV {
  get(key: string): Promise<string | null>
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>
  delete(key: string): Promise<void>
  list(options?: { prefix?: string; limit?: number }): Promise<{ keys: Array<{ name: string }>; list_complete: boolean }>
  /** 测试用：当前所有键 */
  __keys(): string[]
}

export function createMemoryKV(): MemoryKV {
  const store = new Map<string, string>()
  return {
    async get(key) {
      return store.has(key) ? store.get(key)! : null
    },
    async put(key, value) {
      store.set(key, value)
    },
    async delete(key) {
      store.delete(key)
    },
    async list(options) {
      const prefix = options?.prefix ?? ''
      const matched = [...store.keys()].filter((name) => name.startsWith(prefix)).sort()
      const limit = options?.limit
      const sliced = typeof limit === 'number' ? matched.slice(0, limit) : matched
      return { keys: sliced.map((name) => ({ name })), list_complete: sliced.length === matched.length }
    },
    __keys() {
      return [...store.keys()]
    },
  }
}

/** 构造一个 Functions 需要的 env */
export function createEnv(overrides: Record<string, unknown> = {}) {
  return {
    FASTREADER_KV: createMemoryKV(),
    ...overrides,
  }
}
