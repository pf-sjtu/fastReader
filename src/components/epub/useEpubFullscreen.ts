import { useEffect, useState, type RefObject } from 'react'

// 旧版 Safari / IE 的带前缀全屏 API
type VendorFullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => void
  msRequestFullscreen?: () => void
}
type VendorFullscreenDocument = Document & {
  webkitExitFullscreen?: () => void
  msExitFullscreen?: () => void
}

export function useEpubFullscreen(
  cardRef: RefObject<HTMLDivElement | null>,
  externalFullscreen: boolean | undefined,
  onToggleFullscreen: (() => void) | undefined,
) {
  const [internalIsFullscreen, setIsInternalFullscreen] = useState(false)
  const isFullscreen = externalFullscreen !== undefined ? externalFullscreen : internalIsFullscreen

  // 全屏切换函数（只在非外部控制时使用）
  const toggleFullscreen = () => {
    if (onToggleFullscreen) {
      onToggleFullscreen()
    } else {
      if (!cardRef.current) return

      if (!isFullscreen) {
        // 进入全屏
        const el = cardRef.current as VendorFullscreenElement
        if (el.requestFullscreen) {
          el.requestFullscreen()
        } else if (el.webkitRequestFullscreen) {
          el.webkitRequestFullscreen()
        } else if (el.msRequestFullscreen) {
          el.msRequestFullscreen()
        }
      } else {
        // 退出全屏
        const doc = document as VendorFullscreenDocument
        if (doc.exitFullscreen) {
          doc.exitFullscreen()
        } else if (doc.webkitExitFullscreen) {
          doc.webkitExitFullscreen()
        } else if (doc.msExitFullscreen) {
          doc.msExitFullscreen()
        }
      }
    }
  }

  // 监听全屏状态变化（只在内部控制时使用）
  useEffect(() => {
    if (externalFullscreen !== undefined) return

    const handleFullscreenChange = () => {
      setIsInternalFullscreen(!!document.fullscreenElement)
    }

    document.addEventListener('fullscreenchange', handleFullscreenChange)
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange)
    document.addEventListener('msfullscreenchange', handleFullscreenChange)

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange)
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange)
      document.removeEventListener('msfullscreenchange', handleFullscreenChange)
    }
  }, [externalFullscreen])

  return { isFullscreen, toggleFullscreen }
}

export function useEpubFullscreenHeight(
  isFullscreen: boolean,
  showHeader: boolean,
  scrollAreaRef: RefObject<HTMLDivElement | null>,
  shadowRef: RefObject<HTMLDivElement | null>,
) {
  // 动态调整全屏模式下的高度
  useEffect(() => {
    if (!isFullscreen || !scrollAreaRef.current) return

    const adjustHeight = () => {
      if (scrollAreaRef.current) {
        const viewportHeight = window.innerHeight
        const headerHeight = showHeader ? 80 : 40 // 头部高度
        const paddingHeight = 40 // 额外的内边距
        const targetHeight = viewportHeight - headerHeight - paddingHeight

        scrollAreaRef.current.style.height = `${targetHeight}px`

        // 同时调整 shadow DOM 的样式
        if (shadowRef.current) {
          const shadowRoot = shadowRef.current.shadowRoot
          if (shadowRoot) {
            const contentDiv = shadowRoot.querySelector('div')
            if (contentDiv) {
              contentDiv.style.maxHeight = 'none'
              contentDiv.style.height = 'auto'
            }
          }
        }
      }
    }

    adjustHeight()
    window.addEventListener('resize', adjustHeight)

    return () => {
      window.removeEventListener('resize', adjustHeight)
    }
  }, [isFullscreen, showHeader, scrollAreaRef, shadowRef])
}
