import { expect, it } from 'vitest'
import type { ScreenNode } from '../contracts'
import { TREND_FACEPLATE_ID, trendFaceplateId } from './trendActivation'

const numeric = (over: Partial<ScreenNode> = {}): ScreenNode => ({
  id: 'n1', widgetId: 'numeric-box', x: 0, y: 0, width: 120, height: 32,
  props: { label: '绕组温度' },
  tagBindings: { value: 'N1.temp' },
  ...over,
})

it('routes a run-mode numeric box bound to value into the trend dialog', () => {
  expect(trendFaceplateId('run', numeric(), undefined)).toBe(TREND_FACEPLATE_ID)
  expect(trendFaceplateId('run', numeric(), null)).toBe(TREND_FACEPLATE_ID)
})

it('opens the same historical chart for a bound sparkline and respects explicit overrides', () => {
  const sparkline = numeric({ widgetId: 'trend-sparkline' })
  expect(trendFaceplateId('run', sparkline, undefined)).toBe('trend-chart')
  expect(trendFaceplateId('edit', sparkline, undefined)).toBeNull()
  expect(trendFaceplateId('run', { ...sparkline, tagBindings: { value: ' ' } }, null)).toBeNull()
  expect(trendFaceplateId('run', { ...sparkline, faceplateOverride: 'custom' }, undefined)).toBeNull()
  expect(trendFaceplateId('run', sparkline, 'custom')).toBeNull()
})

it('never opens a trend in edit mode so clicks keep selecting the node', () => {
  expect(trendFaceplateId('edit', numeric(), undefined)).toBeNull()
})

it('requires a bound value tag', () => {
  expect(trendFaceplateId('run', numeric({ tagBindings: {} }), undefined)).toBeNull()
  expect(trendFaceplateId('run', numeric({ tagBindings: { value: '' } }), undefined)).toBeNull()
})

it('leaves other widgets and explicit faceplates untouched', () => {
  expect(trendFaceplateId('run', numeric({ widgetId: 'status-led' }), undefined)).toBeNull()
  // manifest 自带 faceplate：交给原有 Faceplate 通道。
  expect(trendFaceplateId('run', numeric(), 'switch-control')).toBeNull()
  // 工程显式覆盖：尊重工程配置，不强行改挂趋势图。
  expect(trendFaceplateId('run', numeric({ faceplateOverride: 'switch-control' }), undefined)).toBeNull()
})

it('honours an explicit empty override as "no faceplate" rather than falling back to trend', () => {
  // `faceplateOverride: null` 语义是「没有 Faceplate」，此时仍允许趋势入口。
  expect(trendFaceplateId('run', numeric({ faceplateOverride: null }), undefined)).toBe(TREND_FACEPLATE_ID)
})
