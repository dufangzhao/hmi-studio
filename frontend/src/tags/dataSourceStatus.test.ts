import { describe, expect, it } from 'vitest'
import type { DeviceReadState, DeviceReadStatus } from '../contracts'
import { resolveDataSourceLight, resolveDisplayHealth } from './dataSourceStatus'

const device = { id: 'trial', enabled: true, protocol: 'modbus-tcp' } as const
const reading = (state: DeviceReadState): DeviceReadStatus =>
  ({ deviceId: 'trial', state, failureCount: 0, message: '', issues: [] })

describe('数据源采集状态', () => {
  it.each([
    ['connected', 'green', '正常'],
    ['disconnected', 'red', '连接异常'], ['retrying', 'red', '连接异常'],
    ['partial', 'red', '连接异常'], ['blocked', 'red', '连接异常'], ['unsupported', 'red', '连接异常'],
    ['stale', 'orange', '程序停止'], ['plc_stopped', 'orange', '程序停止'],
    ['connecting', 'gray', '未采集'], ['disabled', 'gray', '未采集'], ['unconfigured', 'gray', '未采集'],
  ] as const)('%s 对应 %s', (state, tone, label) => {
    expect(resolveDataSourceLight(device, reading(state), false)).toMatchObject({ tone, label })
  })

  it.each(['beckhoff-ads', 'modbus-tcp', 's7'] as const)('仿真工程中的 %s 未采集现场数据', protocol => {
    expect(resolveDataSourceLight({ ...device, protocol }, reading('simulated'))).toMatchObject({
      tone: 'gray', label: '未采集', reason: expect.stringMatching(/仿真模式.*不会持续采集.*切换到现场数据模式/),
    })
  })

  it('识别西门子 S7 设备的在线、离线与心跳停机状态', () => {
    const s7Device = { id: 'plc-s7', enabled: true, protocol: 's7' } as const
    const s7Reading = (state: DeviceReadState): DeviceReadStatus =>
      ({ deviceId: 'plc-s7', state, failureCount: 0, message: '', issues: [] })
    expect(resolveDataSourceLight(s7Device, s7Reading('connected'))).toMatchObject({ tone: 'green', label: '正常' })
    expect(resolveDataSourceLight(s7Device, s7Reading('disconnected'))).toMatchObject({ tone: 'red', label: '连接异常' })
    expect(resolveDataSourceLight(s7Device, s7Reading('stale'))).toMatchObject({ tone: 'orange', label: '程序停止' })
  })

  it('只有已保存且启用的模拟器在仿真运行时显示正常', () => {
    const simulator = { ...device, protocol: 'simulator' } as const
    expect(resolveDataSourceLight(simulator, reading('simulated'))).toMatchObject({
      tone: 'green', label: '正常', reason: expect.stringContaining('模拟器正在运行'),
    })
    expect(resolveDataSourceLight(simulator, reading('simulated'), true).tone).toBe('gray')
    expect(resolveDataSourceLight({ ...simulator, enabled: false }, reading('simulated')).tone).toBe('gray')
  })

  it('区分心跳超时推测的停机和 ADS 直接报告的停机', () => {
    expect(resolveDataSourceLight(device, reading('stale')).reason)
      .toMatch(/心跳变量长时间未变化.*疑似.*心跳变量选错.*超时设置过短.*现场核对/)
    expect(resolveDataSourceLight({ ...device, protocol: 'beckhoff-ads' }, reading('plc_stopped')).reason)
      .toContain('通信正常，PLC 程序未运行')
  })

  it('单次测试没有采集快照，其他数据源或旧配置的正常读数不能亮绿灯', () => {
    expect(resolveDataSourceLight(device, undefined, false).tone).toBe('gray')
    expect(resolveDataSourceLight(device, { ...reading('connected'), deviceId: 'other' }).tone).toBe('gray')
    expect(resolveDataSourceLight(device, reading('connected'), true).tone).toBe('gray')
  })

  it('暂停优先于先前的失败记录', () => {
    expect(resolveDataSourceLight({ ...device, enabled: false }, reading('disconnected')))
      .toMatchObject({ tone: 'gray', label: '未采集', reason: expect.stringContaining('暂停') })
  })

  it('resolveDisplayHealth 综合 WS 通道与 /api/devices/health 汇报 S7 PLC 离线/停机/在线与仿真状态', () => {
    expect(resolveDisplayHealth('disconnected', 'live', null)).toMatchObject({ tone: 'fault', label: '通信中断' })
    expect(resolveDisplayHealth('reconnecting', 'live', null)).toMatchObject({ tone: 'warn', label: '正在重连' })
    expect(resolveDisplayHealth('connected', 'simulator', { mode: 'simulator', tagsEtag: 'v1', devices: [] }))
      .toMatchObject({ tone: 'sim', label: '仿真运行' })
    expect(resolveDisplayHealth('connected', 'live', {
      mode: 'live', tagsEtag: 'v1',
      devices: [{ deviceId: 'plc-s7', protocol: 's7', state: 'connected', lastSuccessMs: 1_700_000_000_000 }],
    })).toMatchObject({ tone: 'ok', label: 'PLC 正常' })
    expect(resolveDisplayHealth('connected', 'live', {
      mode: 'live', tagsEtag: 'v1',
      devices: [{ deviceId: 'plc-s7', protocol: 's7', state: 'disconnected', lastSuccessMs: null }],
    })).toMatchObject({ tone: 'fault', label: 'PLC 离线' })
    expect(resolveDisplayHealth('connected', 'live', {
      mode: 'live', tagsEtag: 'v1',
      devices: [{ deviceId: 'plc-s7', protocol: 's7', state: 'stale', lastSuccessMs: 1_700_000_000_000 }],
    })).toMatchObject({ tone: 'warn', label: 'PLC 停机/超时' })
    expect(resolveDisplayHealth('connected', 'live', {
      mode: 'live', tagsEtag: 'v1',
      devices: [{ deviceId: 'plc-s7', protocol: 's7', state: 'partial', lastSuccessMs: 1_700_000_000_000 }],
    })).toMatchObject({ tone: 'warn', label: '部分点位异常' })
    expect(resolveDisplayHealth('connected', 'live', {
      mode: 'live', tagsEtag: 'v1',
      devices: [{ deviceId: 'plc-s7', protocol: 's7', state: 'connected', lastSuccessMs: 1_700_000_000_000 }],
    }, true)).toMatchObject({ tone: 'warn', label: '通信状态未知' })
  })
})
