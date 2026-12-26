import { create } from 'zustand'

interface Confirmation {
  title: string
  description: string
  action: string
  destructive?: boolean
}

interface Pending extends Confirmation {
  trigger: Element | null
  respond: (accepted: boolean) => void
}

export const useConfirmation = create<{ pending: Pending | null }>(() => ({ pending: null }))

/** 一次只允许一个待确认操作，避免重复点击替换尚未回答的问题。 */
export function confirmAction(options: Confirmation): Promise<boolean> {
  if (useConfirmation.getState().pending) return Promise.resolve(false)
  return new Promise(resolve => {
    const pending: Pending = {
      ...options,
      trigger: document.activeElement,
      respond(accepted) {
        if (useConfirmation.getState().pending !== pending) return
        useConfirmation.setState({ pending: null })
        resolve(accepted)
      },
    }
    useConfirmation.setState({ pending })
  })
}
