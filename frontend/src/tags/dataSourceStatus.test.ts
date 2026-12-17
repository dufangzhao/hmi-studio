import { describe, expect, it } from 'vitest'
import type { DeviceReadState, DeviceReadStatus } from '../contracts'
import { resolveDataSourceLight } from './dataSourceStatus'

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

  it.each(['beckhoff-ads', 'modbus-tcp'] as const)('仿真工程中的 %s 未采集现场数据', protocol => {
    expect(resolveDataSourceLight({ ...device, protocol }, reading('simulated'))).toMatchObject({
      tone: 'gray', label: '未采集', reason: expect.stringMatching(/仿真模式.*不会持续采集.*切换到现场数据模式/),
    })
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
})
