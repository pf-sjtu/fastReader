import { create } from 'zustand'
export interface Choice {
  kind: 'conflict' | 'changed' | 'discard' | 'estimate' | 'source' | 'legacyBatch' | 'downgrade'
  name: string
  detail?: string
  count?: number
}

interface Question extends Choice { answer: (yes: boolean) => void }
export const useQuestions = create<{ queue: Question[] }>(() => ({ queue: [] }))
export function ask(choice: Choice): Promise<boolean> {
  return new Promise(resolve => {
    const q = {
      ...choice, answer: (yes: boolean) => {
        useQuestions.setState(s => ({ queue: s.queue.filter(x => x !== q) }))
        resolve(yes)
      }
    }
    useQuestions.setState(s => ({ queue: [...s.queue, q] }))
  })
}
