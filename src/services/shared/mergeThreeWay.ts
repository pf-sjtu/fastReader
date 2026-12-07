function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, index) => deepEqual(item, b[index]))
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a)
    const keysB = Object.keys(b)
    if (keysA.length !== keysB.length) return false
    return keysA.every((key) => deepEqual(a[key], b[key]))
  }
  return false
}

export interface MergeResult<T> {
  value: T
  conflicts: string[]
}

/**
 * 三方合并。数组与标量视为原子值（冲突时远端胜出）——数组内部合并容易把模型列表改乱。
 */
export function mergeThreeWay<T>(base: unknown, local: unknown, remote: unknown, path = ''): MergeResult<T> {
  const localChanged = !deepEqual(local, base)
  const remoteChanged = !deepEqual(remote, base)

  if (!localChanged) return { value: remote as T, conflicts: [] }
  if (!remoteChanged) return { value: local as T, conflicts: [] }
  if (deepEqual(local, remote)) return { value: local as T, conflicts: [] }

  if (isPlainObject(local) && isPlainObject(remote)) {
    const baseObj = isPlainObject(base) ? base : {}
    const keys = new Set([...Object.keys(local), ...Object.keys(remote), ...Object.keys(baseObj)])
    const out: Record<string, unknown> = {}
    const conflicts: string[] = []

    for (const key of keys) {
      const childPath = path ? `${path}.${key}` : key
      const result = mergeThreeWay(baseObj[key], local[key], remote[key], childPath)
      if (result.value !== undefined) out[key] = result.value
      conflicts.push(...result.conflicts)
    }
    return { value: out as T, conflicts }
  }

  // 标量或数组双改：远端胜出
  return { value: remote as T, conflicts: [path || '(root)'] }
}
function groupWebdavIdentity(data: unknown) {
  const { serverUrl, username, password, ...rest } = (data ?? {}) as Record<string, unknown>
  return { ...rest, identity: [serverUrl, username, password] }
}

// 三方合并不能把一个设备提交的密码与另一设备的地址或用户名组合。
export function mergeWebdavState(base: unknown, local: unknown, remote: unknown): MergeResult<unknown> {
  const merged = mergeThreeWay(groupWebdavIdentity(base), groupWebdavIdentity(local), groupWebdavIdentity(remote))
  const { identity, ...rest } = merged.value as ReturnType<typeof groupWebdavIdentity>
  const [serverUrl, username, password] = identity
  return { ...merged, value: { ...rest, serverUrl, username, password } }
}

// 租约的所有字段必须来自同一次申请或续约。用单元素数组让原有合并器将其视为一个值。
export function mergeBatchState(base: unknown, local: unknown, remote: unknown): MergeResult<unknown> {
  const groupRunner = (data: unknown) => {
    const { runner, ...rest } = (data ?? {}) as Record<string, unknown>
    return { ...rest, runner: [runner] }
  }
  const merged = mergeThreeWay<ReturnType<typeof groupRunner>>(groupRunner(base), groupRunner(local), groupRunner(remote))
  return { ...merged, value: { ...merged.value, runner: merged.value.runner[0] } }
}
