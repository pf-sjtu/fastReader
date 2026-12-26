import 'fake-indexeddb/auto'
import { expect, it } from 'vitest'
import { act } from 'react'
import i18n from '@/i18n'
import { ask } from '@/services/cloudWrite/decision'
import { CloudWriteDialog } from '@/components/CloudWriteDialog'
import { click, findButton, mount, pressKey, waitFor } from './uiTestUtils'

it('降级确认呈现有效章数，默认保留云端，Esc 取消，只有显式替换才同意', async () => {
  const ui = mount(<CloudWriteDialog />)
  try {
    for (const choice of ['Escape', 'keep', 'downgradeYes']) {
      const detail = i18n.t('cloudWrite.coverage', { before: 10, after: 3 })
      let result!: Promise<boolean>
      act(() => { result = ask({ kind: 'downgrade', name: '书.md', detail }) })
      await waitFor(() => expect(document.activeElement).toBe(findButton(i18n.t('cloudWrite.keep'))))
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain(detail)
      if (choice === 'Escape') pressKey(document.activeElement!, 'Escape')
      else click(findButton(i18n.t(`cloudWrite.${choice}`)))
      expect(await result).toBe(choice === 'downgradeYes')
    }
  } finally { ui.unmount() }
})
