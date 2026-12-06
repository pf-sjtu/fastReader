/**
 * 书内跳转的返回栈：按 Book 实例分栈（换书即换栈，不会跳进另一本书），最多保留 20 项。
 * 放在模块级而非组件状态里：跳转会换章，阅读器可能随之重挂，栈必须活下来。
 */
import type { SourceLocator } from '@/services/source/locator'

export const MAX_BACK_ENTRIES = 20

const stacks = new WeakMap<object, SourceLocator[]>()

export function pushBack(book: object, locator: SourceLocator): void {
  const stack = stacks.get(book) ?? []
  stack.push(locator)
  if (stack.length > MAX_BACK_ENTRIES) stack.splice(0, stack.length - MAX_BACK_ENTRIES)
  stacks.set(book, stack)
}

export function peekBack(book: object): SourceLocator | undefined {
  return stacks.get(book)?.at(-1)
}

export function popBack(book: object): SourceLocator | undefined {
  return stacks.get(book)?.pop()
}

export function backDepth(book: object): number {
  return stacks.get(book)?.length ?? 0
}
