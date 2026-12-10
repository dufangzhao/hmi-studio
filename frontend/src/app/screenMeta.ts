import type { ScreenJson } from '../contracts'

/**
 * 画面级设置草稿。`HmiCanvasHandle` 只暴露节点/连线级别的写入，
 * 因此画面标题、画布尺寸、网格与主题覆写由壳层持有并在保存时合并。
 * 画布尺寸/网格属于渲染基线，保存并重新加载后生效，避免打断编辑事务与 Undo 栈。
 */
export interface ScreenMetaDraft {
  title?: string
  width?: number
  height?: number
  gridSize?: number
  themeOverride?: string | null
}

export function isScreenMetaDirty(draft: ScreenMetaDraft): boolean {
  return Object.keys(draft).length > 0
}

export function applyScreenMeta(screen: ScreenJson, draft: ScreenMetaDraft): ScreenJson {
  if (!isScreenMetaDirty(draft)) return screen
  const next: ScreenJson = { ...screen, canvas: { ...screen.canvas } }
  if (draft.title !== undefined) next.title = draft.title
  if (draft.width !== undefined) next.canvas.width = draft.width
  if (draft.height !== undefined) next.canvas.height = draft.height
  if (draft.gridSize !== undefined) next.canvas.gridSize = draft.gridSize
  if (draft.themeOverride !== undefined) next.themeOverride = draft.themeOverride
  return next
}
