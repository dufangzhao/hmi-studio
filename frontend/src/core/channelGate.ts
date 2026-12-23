import type { TagRuntimeValue } from '../contracts'
import { isQualityReliable } from './quality'

/**
 * 共享通道门控绑定（如 2DB 直流测量被试/陪试互斥切换）：
 * 由监测卡片传递给趋势弹窗，确保通道失效、冲突或反馈质量异常时，
 * 已打开的趋势窗口与卡片保持完全一致的读数遮蔽与刷新禁用策略。
 */
export interface ChannelGateSpec {
  activeGateTag?: string
  conflictTag?: string
  exclusivePeerTag?: string
  inactiveText?: string
  conflictText?: string
}

export type ChannelGateState = 'none' | 'active' | 'inactive' | 'unknown' | 'conflict'

export interface ChannelGateResult {
  state: ChannelGateState
  masked: boolean
  badge: { tone: 'good' | 'muted' | 'unknown' | 'alarm'; text: string } | null
}

function reliableBool(sample: TagRuntimeValue | undefined, expectedId?: string): boolean | undefined {
  if (!sample) return undefined
  if (expectedId && sample.id !== expectedId) return undefined
  if (!isQualityReliable(sample.quality) || typeof sample.value !== 'boolean') return undefined
  return sample.value
}

export function evaluateChannelGate(options: {
  gateBound: boolean
  conflictBound: boolean
  peerBound: boolean
  activeGateValue?: TagRuntimeValue
  conflictValue?: TagRuntimeValue
  peerValue?: TagRuntimeValue
  activeGateTag?: string
  conflictTag?: string
  exclusivePeerTag?: string
  inactiveText?: string
  conflictText?: string
}): ChannelGateResult {
  const {
    gateBound,
    conflictBound,
    peerBound,
    activeGateValue,
    conflictValue,
    peerValue,
    activeGateTag,
    conflictTag,
    exclusivePeerTag,
    inactiveText = '未切入',
    conflictText = '通道冲突',
  } = options
  const anyGateControl = gateBound || conflictBound || peerBound

  const gateVal = gateBound ? reliableBool(activeGateValue, activeGateTag) : undefined
  const conflictVal = conflictBound ? reliableBool(conflictValue, conflictTag) : undefined
  const peerVal = peerBound ? reliableBool(peerValue, exclusivePeerTag) : undefined

  const conflictActive = (conflictBound && conflictVal === true) ||
    (gateBound && peerBound && gateVal === true && peerVal === true)
  const gateUnknown = anyGateControl && !conflictActive && (
    (gateBound && gateVal === undefined) ||
    (conflictBound && conflictVal === undefined) ||
    (peerBound && peerVal === undefined)
  )

  let state: ChannelGateState = 'none'
  if (conflictActive) {
    state = 'conflict'
  } else if (gateUnknown) {
    state = 'unknown'
  } else if (anyGateControl) {
    if ((gateBound && gateVal === false) || (!gateBound && peerBound && peerVal === true)) {
      state = 'inactive'
    } else if ((!gateBound || gateVal === true) && (!conflictBound || conflictVal === false) && (!peerBound || peerVal === false)) {
      state = 'active'
    } else {
      state = 'unknown'
    }
  }

  const masked = state === 'conflict' || state === 'unknown' || state === 'inactive'
  const badge = state === 'conflict'
    ? { tone: 'alarm' as const, text: conflictText }
    : state === 'unknown'
      ? { tone: 'unknown' as const, text: '状态未知' }
      : state === 'inactive'
        ? { tone: 'muted' as const, text: inactiveText }
        : state === 'active'
          ? { tone: 'good' as const, text: '当前切入' }
          : null

  return { state, masked, badge }
}
