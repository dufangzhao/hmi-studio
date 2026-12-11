import type { ScreenJson } from '../contracts'

/**
 * 壳层持有画面级草稿并在保存时与节点、连线合并。AI 应用把草稿变更记入同一笔 History 事务。
 * 画布尺寸和网格在保存并重新加载后生效，保留编辑中的画布及撤销栈。
 */
export interface ScreenMetaDraft {
  title?: string
  width?: number
  height?: number
  gridSize?: number
  backgroundToken?: string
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
  if (draft.backgroundToken !== undefined) next.canvas.backgroundToken = draft.backgroundToken
  if (draft.themeOverride !== undefined) next.themeOverride = draft.themeOverride
  return next
}

export function diffScreenMeta(base: ScreenJson, next: ScreenJson): ScreenMetaDraft {
  const draft: ScreenMetaDraft = {}
  if (base.title !== next.title) draft.title = next.title
  if ((base.themeOverride ?? null) !== (next.themeOverride ?? null)) draft.themeOverride = next.themeOverride ?? null
  for (const key of ['width', 'height', 'gridSize'] as const) {
    if (base.canvas[key] !== next.canvas[key]) draft[key] = next.canvas[key]
  }
  if (base.canvas.backgroundToken !== next.canvas.backgroundToken) draft.backgroundToken = next.canvas.backgroundToken
  return draft
}
