import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { QualityPanel } from '@/components/qualityChecks/QualityPanel'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import '@/index.css'

const sentence = '全市截至年底常住人口增加了150人。'
const chapters = Array.from({ length: 20 }, (_, i) => ({
  id: 'cloud-' + i, title: '章名' + 'x'.repeat(150), processed: true, content: '', summary: sentence + '\n\n' + sentence,
}))

export function Fixture() {
  const [open, setOpen] = useState(true)
  const [action, setAction] = useState('')
  return <>
    <button type="button" onClick={() => setOpen(true)}>打开</button>
    <output>{action}</output>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent aria-describedby={undefined} className="max-h-[90dvh] w-[95vw] max-w-3xl grid-rows-[auto_minmax(0,1fr)]">
        <DialogHeader><DialogTitle>本机质检</DialogTitle></DialogHeader>
        <QualityPanel bookSummary={{ title: '样书', author: '', chapters, connections: '', overallSummary: '' }}
          onClose={() => setOpen(false)} onNavigateChapter={setAction} onRegenerate={id => setAction('确认 ' + id)} />
      </DialogContent>
    </Dialog>
  </>
}
createRoot(document.getElementById('root')!).render(<Fixture />)
