import { useEffect, useState } from 'react'
import { useProgressClock } from './useProcessingDetails'

export function Elapsed({ since }: { since?: number | string }) {
  const [start] = useState(Date.now)
  const now = useProgressClock()
  const startedAt = typeof since === 'string' ? Date.parse(since) : since ?? start
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000))
  const part = (n: number) => String(n).padStart(2, '0')
  return <span className="shrink-0 tabular-nums">{part(Math.floor(seconds / 60))}:{part(seconds % 60)}</span>
}

/** 只有阶段进入播报区。章名、用时、倒计时和百分比只供查看。 */
export function ProgressAnnouncement({ step, chapterStage, running, phase }: {
  step: string; chapterStage: string; progress?: number; running: boolean; phase?: string
}) {
  const text = phase ?? (running && /\d+\s*\/\s*\d+/.test(step) ? chapterStage : step)
  const [announcement, setAnnouncement] = useState('')
  useEffect(() => setAnnouncement(text), [text])
  return <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</span>
}
