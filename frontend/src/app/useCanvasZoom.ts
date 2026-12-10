import { useEffect, useState } from 'react'
import type { RefObject } from 'react'

/**
 * X6 v3 把缩放写入 `.x6-graph-svg-viewport` 的 `transform`。
 * `HmiCanvasHandle` 未暴露只读缩放值，这里只做显示用途的读取，读取失败时保留上一次百分比。
 * `generation` 变化（切换运行/编辑态导致画布宿主重挂载）时重新绑定观察器。
 */
export function useCanvasZoomLabel(
  host: RefObject<HTMLElement | null>,
  generation: string,
): string {
  const [scale, setScale] = useState(1)

  useEffect(() => {
    const element = host.current
    if (!element) return
    let frame = 0

    const read = () => {
      frame = 0
      const viewport = element.querySelector<SVGGElement>('.x6-graph-svg-viewport')
      if (!viewport) return
      const transform = viewport.getAttribute('transform') ?? ''
      const match = transform.match(/matrix\(\s*([-\d.eE+]+)/)
      const next = match ? Number(match[1]) : 1
      if (Number.isFinite(next) && next > 0) {
        setScale((current) => (Math.abs(current - next) < 0.001 ? current : next))
      }
    }
    const schedule = () => {
      if (frame !== 0) return
      frame = requestAnimationFrame(read)
    }
    read()
    const observer = new MutationObserver(schedule)
    observer.observe(element, { attributes: true, attributeFilter: ['transform'], subtree: true })
    return () => {
      observer.disconnect()
      if (frame !== 0) cancelAnimationFrame(frame)
    }
  }, [host, generation])

  return `${Math.round(scale * 100)}%`
}
