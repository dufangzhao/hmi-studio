import type { ScreenNode } from '../contracts'
import type { CanvasMode } from './serialization'

/** 趋势弹窗的伪 Faceplate ID：不落在 `src/faceplates/` 目录，由 `FaceplateHost` 分流。 */
export const TREND_FACEPLATE_ID = 'trend-chart'

/**
 * `numeric-box` 在运行态绑定了 `value` 点位时走 `trend-chart` 趋势弹窗。
 *
 * 不修改 `numeric-box/manifest.json`（保持 `gen-widget-ref --check` 零漂移）：
 * 趋势入口完全由画布在运行态推导，编辑态点击仍只选中节点。
 *
 * 单独成文件是为了让这条纯函数能在 node 测试环境直接验证，
 * 而不必连带加载 `@antv/x6`（它在 node 下无法作为 ESM 解析）。
 */
export function trendFaceplateId(
  mode: CanvasMode,
  node: ScreenNode,
  faceplate: string | null | undefined,
): string | null {
  if (mode !== 'run') return null
  if (node.widgetId !== 'numeric-box') return null
  // 显式 `faceplateOverride` 优先：允许工程把某个数值框改挂到其他 Faceplate。
  if (node.faceplateOverride !== undefined && node.faceplateOverride !== null) return null
  if (faceplate) return null
  const tagId = node.tagBindings.value
  return typeof tagId === 'string' && tagId.length > 0 ? TREND_FACEPLATE_ID : null
}
