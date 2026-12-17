import type { DeviceReadState, DeviceReadStatus } from '../contracts'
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
