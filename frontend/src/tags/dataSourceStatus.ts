import type { DataSourceMode, DeviceHealthSnapshot, DeviceReadState, DeviceReadStatus } from '../contracts'
import type { ConnectionStatus } from '../services/wsClient'
import { formatDeviceEndpoint, protocolLabel, type EditableDevice } from './tagDraft'

const LIGHTS = {
  green: { tone: 'green', label: '正常' },
  red: { tone: 'red', label: '连接异常' },
  orange: { tone: 'orange', label: '程序停止' },
  gray: { tone: 'gray', label: '未采集' },
} as const

const reasons: Record<DeviceReadState, string> = {
  simulated: '模拟器正在运行，当前提供仿真值。',
  connected: '上位机正在读取实时值。',
  disconnected: '未收到 PLC 回复。请检查网络和通信地址。',
  retrying: '上位机正在重试。请检查网络和 PLC 通信服务。',
  blocked: '此连接尚未获准访问，请联系管理员。',
  unsupported: '当前服务不支持该协议。请核对通信方式。',
  partial: '部分变量读取失败。请核对变量地址和类型。',
  stale: '心跳变量长时间未变化，疑似 PLC 程序已停止。也可能是心跳变量选错或超时设置过短，请结合现场核对。',
  plc_stopped: '通信正常，PLC 程序未运行。请联系现场人员确认。',
  disabled: '采集已暂停。请在数据源页恢复采集。',
  unconfigured: '没有可读取的变量。请检查变量地址和读取权限。',
  connecting: '正在等待首次读取。',
}

export function resolveDataSourceLight(
  device: Pick<EditableDevice, 'id' | 'enabled' | 'protocol'>, reading?: DeviceReadStatus, unsaved = false,
) {
  if (unsaved) return { ...LIGHTS.gray, reason: '配置尚未保存。测试连接不会开始持续采集。' }
  if (!device.enabled) return { ...LIGHTS.gray, reason: reasons.disabled }
  if (!reading || reading.deviceId !== device.id || !Object.hasOwn(reasons, reading.state)) {
    return { ...LIGHTS.gray, reason: '暂时没有采集状态。请检查上位机服务。' }
  }
  const reason = reasons[reading.state]
  switch (reading.state) {
    case 'simulated':
      return device.protocol === 'simulator'
        ? { ...LIGHTS.green, reason }
        : { ...LIGHTS.gray, reason: '当前工程处于仿真模式，不会持续采集该 PLC 的现场数据。请在工程配置中切换到现场数据模式后再采集。' }
    case 'connected': return { ...LIGHTS.green, reason }
    case 'plc_stopped': case 'stale': return { ...LIGHTS.orange, reason }
    case 'disconnected': case 'retrying': case 'blocked': case 'unsupported': case 'partial':
      return { ...LIGHTS.red, reason }
    default: return { ...LIGHTS.gray, reason }
  }
}

export function sourceLabel(device: EditableDevice) {
  return `${device.id} · ${protocolLabel(device.protocol)}（${formatDeviceEndpoint(device)}）`
}

export interface DisplayHealthIndicator {
  tone: 'ok' | 'warn' | 'fault' | 'sim' | 'muted'
  label: string
  detail: string
}

const OFFLINE_FAULT_STATES = new Set(['disconnected', 'retrying', 'blocked', 'unsupported'])
const STALE_STATES = new Set(['stale', 'plc_stopped'])

/** 综合 WebSocket 链路与 `/api/devices/health` 汇总监控态通信状态。 */
export function resolveDisplayHealth(
  wsStatus: ConnectionStatus,
  dataSourceMode: DataSourceMode | undefined,
  health: DeviceHealthSnapshot | null | undefined,
  healthUnavailable = false,
): DisplayHealthIndicator {
  if (wsStatus === 'disconnected') {
    return { tone: 'fault', label: '通信中断', detail: '与监控服务实时通道已断开，正在等待恢复。' }
  }
  if (wsStatus === 'reconnecting') {
    return { tone: 'warn', label: '正在重连', detail: '与监控服务实时通道中断，正在自动重连。' }
  }
  if (wsStatus === 'connecting') {
    return { tone: 'muted', label: '连接中', detail: '正在建立监控服务实时连接。' }
  }

  if (healthUnavailable) {
    return { tone: 'warn', label: '通信状态未知', detail: '设备健康检查连续失败，无法确认现场 PLC 通信状态。' }
  }

  const effectiveMode = health?.mode ?? dataSourceMode
  if (effectiveMode === 'simulator') {
    return { tone: 'sim', label: '仿真运行', detail: '当前数据源为仿真模式，展示本地模拟数据。' }
  }

  const activeDevices = (health?.devices ?? []).filter(
    (entry) => entry.protocol !== 'simulator' && entry.state !== 'disabled',
  )
  if (!health) {
    return { tone: 'ok', label: '实时在线', detail: '实时通道已连接，正在同步设备通信状态。' }
  }
  if (activeDevices.length === 0) {
    return { tone: 'muted', label: '无启用 PLC', detail: '当前未启用任何现场 PLC 数据源。' }
  }

  const faulted = activeDevices.filter((entry) => OFFLINE_FAULT_STATES.has(entry.state))
  if (faulted.length > 0) {
    const names = faulted.map((entry) => `${entry.deviceId}(${entry.protocol.toUpperCase()})`).join('、')
    return {
      tone: 'fault',
      label: faulted.length === activeDevices.length ? 'PLC 离线' : `PLC 异常 ${faulted.length}/${activeDevices.length}`,
      detail: `现场设备通信异常：${names}`,
    }
  }

  const partial = activeDevices.filter((entry) => entry.state === 'partial')
  if (partial.length > 0) {
    const names = partial.map((entry) => `${entry.deviceId}(${entry.protocol.toUpperCase()})`).join('、')
    return {
      tone: 'warn',
      label: partial.length === activeDevices.length ? '部分点位异常' : `部分点位异常 ${partial.length}/${activeDevices.length}`,
      detail: `部分变量读取失败，请核对地址或数据类型：${names}`,
    }
  }

  const stale = activeDevices.filter((entry) => STALE_STATES.has(entry.state))
  if (stale.length > 0) {
    const names = stale.map((entry) => `${entry.deviceId}(${entry.protocol.toUpperCase()})`).join('、')
    return {
      tone: 'warn',
      label: 'PLC 停机/超时',
      detail: `心跳超时或 PLC 程序未运行：${names}`,
    }
  }

  const connected = activeDevices.filter((entry) => entry.state === 'connected')
  if (connected.length === activeDevices.length) {
    const names = connected.map((entry) => `${entry.deviceId}(${entry.protocol.toUpperCase()})`).join('、')
    return {
      tone: 'ok',
      label: 'PLC 正常',
      detail: `所有启用现场设备通信正常：${names}`,
    }
  }

  return {
    tone: 'warn',
    label: 'PLC 等待采集',
    detail: `现场设备尚未完成首次有效采集（${connected.length}/${activeDevices.length} 正常）。`,
  }
}
