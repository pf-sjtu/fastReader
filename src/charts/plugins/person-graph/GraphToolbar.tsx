import { useTranslation } from 'react-i18next'
import { Slider } from '@/components/ui/slider'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { Maximize2, RefreshCw, SlidersHorizontal } from 'lucide-react'

interface GraphToolbarProps {
  force: number
  showForce: boolean
  onFit: () => void
  onRelayout: () => void
  onToggleForce: () => void
  onForceChange: (force: number | undefined) => void
}

export function GraphToolbar({ force, showForce, onFit, onRelayout, onToggleForce, onForceChange }: GraphToolbarProps) {
  const { t } = useTranslation()
  return (
    <div className="mb-2 flex flex-wrap items-center gap-1.5">
      <Button type="button" variant="outline" size="sm" className="text-xs" onClick={onFit}>
        <Maximize2 className="h-3 w-3 mr-1" />
        {t('results.charts.fitView')}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="text-xs"
        onClick={onRelayout}
      >
        <RefreshCw className="h-3 w-3 mr-1" />
        {t('results.charts.relayout')}
      </Button>
      <Button
        type="button"
        variant={showForce ? 'secondary' : 'outline'}
        size="sm"
        className="text-xs"
        aria-expanded={showForce}
        onClick={onToggleForce}
      >
        <SlidersHorizontal className="h-3 w-3 mr-1" />
        {t('results.charts.forceStrength')}
        <span className="ml-1 tabular-nums text-muted-foreground">{force}</span>
      </Button>
      {showForce && (
        <div className="flex min-w-[10rem] flex-1 items-center gap-2 px-1">
          <Label htmlFor="graph-force" className="sr-only">
            {t('results.charts.forceStrength')}
          </Label>
          <Slider
            id="graph-force"
            className="w-full"
            min={0}
            max={100}
            step={1}
            value={[force]}
            onValueChange={(v) => onForceChange(v[0])}
          />
        </div>
      )}
    </div>
  )
}
