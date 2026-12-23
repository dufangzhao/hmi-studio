import { describe, expect, it } from 'vitest'
import { parseAppUrlParams } from './urlParams'

describe('parseAppUrlParams', () => {
  it('默认返回运行态、非只读、无画面与主题覆盖', () => {
    expect(parseAppUrlParams('')).toEqual({
      embed: false,
      display: false,
      readonly: false,
      screenId: null,
      screenParamPresent: false,
      theme: null,
      edit: false,
    })
  })

  it('解析嵌入态完整参数', () => {
    expect(parseAppUrlParams('?mode=embed&screen=main-power&readonly=1&theme=control-dark')).toEqual({
      embed: true,
      display: false,
      readonly: true,
      screenId: 'main-power',
      screenParamPresent: true,
      theme: 'control-dark',
      edit: false,
    })
  })

  it('解析 display 监控大屏态参数并保持与 embed 互斥', () => {
    expect(parseAppUrlParams('?mode=display&screen=bench-1&theme=control-dark')).toEqual({
      embed: false,
      display: true,
      readonly: false,
      screenId: 'bench-1',
      screenParamPresent: true,
      theme: 'control-dark',
      edit: false,
    })
    expect(parseAppUrlParams('?mode=DISPLAY').display).toBe(false)
    expect(parseAppUrlParams('?mode=display').embed).toBe(false)
  })

  it('解析 edit=1 编辑态直达标志', () => {
    expect(parseAppUrlParams('?edit=1').edit).toBe(true)
    expect(parseAppUrlParams('?edit=true').edit).toBe(true)
    expect(parseAppUrlParams('?edit=0').edit).toBe(false)
  })

  it('只把 mode=embed 视为嵌入态，其余 mode 值保持运行态', () => {
    expect(parseAppUrlParams('?mode=dev').embed).toBe(false)
    expect(parseAppUrlParams('?mode=EMBED').embed).toBe(false)
  })

  it('接受 1/true/yes/on 作为只读开关', () => {
    for (const flag of ['1', 'true', 'TRUE', 'yes', 'on']) {
      expect(parseAppUrlParams(`?readonly=${flag}`).readonly).toBe(true)
    }
    for (const flag of ['0', 'false', 'no', '']) {
      expect(parseAppUrlParams(`?readonly=${flag}`).readonly).toBe(false)
    }
  })

  it('把空白的 screen/theme 视作缺省，同时保留 screenParamPresent 区分显式空参', () => {
    const params = parseAppUrlParams('?screen=%20%20&theme=')
    expect(params.screenId).toBeNull()
    expect(params.screenParamPresent).toBe(true)
    expect(params.theme).toBeNull()
    expect(parseAppUrlParams('?mode=display&screen=').screenParamPresent).toBe(true)
    expect(parseAppUrlParams('?mode=display').screenParamPresent).toBe(false)
  })

  it('容忍带前导问号与不带前导问号的查询串', () => {
    expect(parseAppUrlParams('mode=embed&screen=a')).toEqual(parseAppUrlParams('?mode=embed&screen=a'))
    expect(parseAppUrlParams('mode=display&screen=b')).toEqual(parseAppUrlParams('?mode=display&screen=b'))
  })
})
