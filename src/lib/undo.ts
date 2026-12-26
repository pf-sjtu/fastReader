import { create } from 'zustand'

interface UndoItem {
  id: number
  message: string
  undo: () => void | Promise<void>
}

export const useUndoItems = create<{ items: UndoItem[] }>(() => ({ items: [] }))
let sequence = 0

export function offerUndo(message: string, undo: UndoItem['undo']) {
  const item = { id: ++sequence, message, undo }
  useUndoItems.setState(({ items }) => ({ items: [...items, item] }))
}

export function dismissUndo(id: number) {
  useUndoItems.setState(({ items }) => ({ items: items.filter(item => item.id !== id) }))
}
