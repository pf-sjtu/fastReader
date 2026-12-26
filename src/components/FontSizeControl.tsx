import React, { useState, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { PanelHeader } from '@/components/ui/section-heading'
import { Minus, Plus, RotateCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { FONT_SCALE_EVENT } from '@/lib/figureType'

/**
 * 写入字号并广播：图（mermaid / 沙箱 html / 离线包）的字号是写进产物自身的，
 * 改 CSS 变量不会触发它们重渲染，所以由这里派发事件（见 lib/figureType.ts 与 components/useFigureType.ts）。
 */
function applyFontScale(scale: number) {
  document.documentElement.style.setProperty('--font-scale', scale.toString())
  window.dispatchEvent(new Event(FONT_SCALE_EVENT))
}

interface FontSizeControlProps {
  className?: string
  showLabel?: boolean
  variant?: 'compact' | 'full'
}

export const FontSizeControl: React.FC<FontSizeControlProps> = ({
  className = '',
  showLabel = true,
  variant = 'compact'
}) => {
  const { t } = useTranslation()
  const [fontScale, setFontScale] = useState(1)

  // 从localStorage读取保存的字体大小设置
  useEffect(() => {
    const savedScale = localStorage.getItem('font-scale')
    if (savedScale) {
      const scale = parseFloat(savedScale)
      if (!isNaN(scale) && scale >= 0.5 && scale <= 2) {
        setFontScale(scale)
        applyFontScale(scale)
      }
    }
  }, [])

  // 工具栏与窄屏对话框可能同时挂载，缩放后同步两处的倍率。
  useEffect(() => {
    const sync = () => setFontScale(Number(localStorage.getItem('font-scale')) || 1)
    window.addEventListener(FONT_SCALE_EVENT, sync)
    return () => window.removeEventListener(FONT_SCALE_EVENT, sync)
  }, [])

  const updateFontScale = (scale: number) => {
    setFontScale(scale)
    localStorage.setItem('font-scale', scale.toString())
    applyFontScale(scale)
  }

  const increaseFontSize = () => {
    const newScale = Math.min(fontScale + 0.1, 2)
    updateFontScale(newScale)
  }

  const decreaseFontSize = () => {
    const newScale = Math.max(fontScale - 0.1, 0.5)
    updateFontScale(newScale)
  }

  const resetFontSize = () => {
    updateFontScale(1)
  }

  if (variant === 'compact') {
    return (
      <div className={`flex items-center gap-2 ${className}`}>
        {showLabel && (
          <span className="text-sm font-medium text-muted-foreground">
            {t('fontSize.control')}
          </span>
        )}
        <Button
          variant="outline"
          size="sm"
          onClick={decreaseFontSize}
          disabled={fontScale <= 0.5}
          title={t('fontSize.decrease')}
        >
          <Minus className="h-4 w-4" />
        </Button>
        <span className="text-sm font-medium px-2 min-w-[60px] text-center">
          {Math.round(fontScale * 100)}%
        </span>
        <Button
          variant="outline"
          size="sm"
          onClick={increaseFontSize}
          disabled={fontScale >= 2}
          title={t('fontSize.increase')}
        >
          <Plus className="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={resetFontSize}
          disabled={fontScale === 1}
          title={t('fontSize.reset')}
        >
          <RotateCcw className="h-4 w-4" />
        </Button>
      </div>
    )
  }

  return (
    <Card className={`w-full ${className}`}>
      <CardContent className="p-4">
        <PanelHeader
          title={t('fontSize.title')}
          description={t('fontSize.description')}
          actions={
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={decreaseFontSize}
                disabled={fontScale <= 0.5}
              >
                <Minus className="h-4 w-4 mr-1" />
                {t('fontSize.decrease')}
              </Button>
              <span className="text-sm font-medium px-3 py-1 bg-muted rounded-md min-w-[80px] text-center">
                {Math.round(fontScale * 100)}%
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={increaseFontSize}
                disabled={fontScale >= 2}
              >
                <Plus className="h-4 w-4 mr-1" />
                {t('fontSize.increase')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={resetFontSize}
                disabled={fontScale === 1}
              >
                <RotateCcw className="h-4 w-4 mr-1" />
                {t('fontSize.reset')}
              </Button>
            </div>
          }
        />
        <div className="mt-2 text-xs text-muted-foreground">
          {t('fontSize.currentScale')}: {fontScale}x 
          ({t('fontSize.baseSize')}: 16px)
        </div>
      </CardContent>
    </Card>
  )
}
