import type { ScreenNode } from '../contracts'
import type { CanvasMode } from './serialization'

/** 趋势弹窗的伪 Faceplate ID：不落在 `src/faceplates/` 目录，由 `FaceplateHost` 分流。 */
export const TREND_FACEPLATE_ID = 'trend-chart'

/** 数值框和迷你趋势共用 FaceplateHost 的历史趋势入口。 */
export function trendFaceplateId(
  mode: CanvasMode,
  node: ScreenNode,
  faceplate: string | null | undefined,
): string | null {
  if (mode !== 'run') return null
  if (node.widgetId !== 'numeric-box' && node.widgetId !== 'trend-sparkline') return null
  // 显式 `faceplateOverride` 优先：允许工程把某个数值框改挂到其他 Faceplate。
  if (node.faceplateOverride !== undefined && node.faceplateOverride !== null) return null
  if (faceplate) return null
  const tagId = node.tagBindings.value
  return typeof tagId === 'string' && tagId.trim() ? TREND_FACEPLATE_ID : null
}
