import { describe, expect, it } from 'vitest'
import type { ScreenJson } from '../contracts'
import { applyScreenMeta, isScreenMetaDirty } from './screenMeta'

const base: ScreenJson = {
  schemaVersion: '1.0',
  id: 'main-power',
  title: '电力系统',
  revision: 3,
  canvas: { width: 1600, height: 900, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  themeOverride: null,
  nodes: [],
  edges: [],
}

describe('screenMeta', () => {
  it('空草稿视为不脏且原样返回基线', () => {
    expect(isScreenMetaDirty({})).toBe(false)
    expect(applyScreenMeta(base, {})).toBe(base)
  })

  it('仅覆写草稿中出现的字段', () => {
    const next = applyScreenMeta(base, { title: '新标题', gridSize: 20 })
    expect(next.title).toBe('新标题')
    expect(next.canvas.gridSize).toBe(20)
    expect(next.canvas.width).toBe(base.canvas.width)
    expect(next.canvas.backgroundToken).toBe(base.canvas.backgroundToken)
    expect(next.revision).toBe(3)
  })

  it('不修改传入的画布基线对象', () => {
    applyScreenMeta(base, { width: 800 })
    expect(base.canvas.width).toBe(1600)
  })

  it('themeOverride 显式写 null 时清除主题覆盖', () => {
    const themed: ScreenJson = { ...base, themeOverride: 'control-dark' }
    expect(applyScreenMeta(themed, { themeOverride: null }).themeOverride).toBeNull()
    expect(applyScreenMeta(themed, {}).themeOverride).toBe('control-dark')
  })

  it('存在任意字段即判定为脏', () => {
    expect(isScreenMetaDirty({ title: 'x' })).toBe(true)
    expect(isScreenMetaDirty({ themeOverride: null })).toBe(true)
  })
})
