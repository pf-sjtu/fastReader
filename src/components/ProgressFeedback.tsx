import { useEffect, useState } from 'react'

export function Elapsed({ since }: { since?: number | string }) {
  const [start] = useState(Date.now)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const startedAt = typeof since === 'string' ? Date.parse(since) : since ?? start
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000))
  const part = (n: number) => String(n).padStart(2, '0')
  return <span className="shrink-0 tabular-nums">{part(Math.floor(seconds / 60))}:{part(seconds % 60)}</span>
}

/** 只让阶段与四分之一进度进入播报区。章名、用时与精确百分比只供查看。 */
export function ProgressAnnouncement({ step, chapterStage, progress, running }: {
  step: string; chapterStage: string; progress: number; running: boolean
}) {
  const phase = running && /\d+\s*\/\s*\d+/.test(step) ? chapterStage : step
  const milestone = Math.floor(progress / 25) * 25
  const text = running && milestone > 0 && milestone < 100 ? `${phase} · ${milestone}%` : phase
  const [announcement, setAnnouncement] = useState('')
  useEffect(() => setAnnouncement(text), [text])
  return <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</span>
}
