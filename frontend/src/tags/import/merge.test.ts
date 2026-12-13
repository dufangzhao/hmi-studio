import { describe, expect, it } from 'vitest'
import type { TagDefinition, TagsJson } from '../../contracts'
import { autoMapping, clone, demoCatalog, sheet } from './fixtures'
import { buildTagImportPreview } from './merge'
import type { TagImportDefaults } from './types'

function run(
  catalog: TagsJson,
  headers: string[],
  data: (string | number | boolean | null)[][],
  defaults: TagImportDefaults = {},
) {
  const parsed = sheet(headers, data)
  return {
    parsed,
    preview: buildTagImportPreview({
      catalog,
      rows: parsed.rows,
      headerRowIndex: 0,
      mapping: autoMapping(parsed.rows),
      defaults,
    }),
  }
}

const basicHeaders = ['信号编号', '信号名称', '单位', '数据类型', '读写权限', '设备编号']

function tag(catalog: TagsJson, id: string): TagDefinition | undefined {
  return catalog.tags.find((item) => item.id === id)
}

describe('按编号合并与预览差异', () => {
  it('新增两条、改名一条、保留未提供字段，并重复导入无变化', () => {
    const { preview } = run(demoCatalog, basicHeaders, [
      ['T02.Temp1', 'T02 主变油温', '', '', '', ''],
      ['NEW.1', '1#风机启动', '', 'bool', 'rw', 'mb-1'],
      ['NEW.2', '2#风机启动', '', 'float', 'ro', 'sim-1'],
      ['T02.Temp2', 'T02 绕组温度', '℃', '', '', ''],
    ])

    expect(preview.applicable).toBe(true)
    expect(preview.counts).toMatchObject({ added: 2, modified: 1, unchanged: 1, errors: 0 })
    expect(preview.catalog.tags).toHaveLength(5)

    const renamed = tag(preview.catalog, 'T02.Temp1')!
    expect(renamed.name).toBe('T02 主变油温')
    expect(renamed.unit).toBe('℃')
    expect(renamed.address).toEqual(demoCatalog.tags[0].address)
    expect(renamed.alarm).toEqual(demoCatalog.tags[0].alarm)
    expect(renamed.history).toEqual(demoCatalog.tags[0].history)

    const added = tag(preview.catalog, 'NEW.1')!
    expect(added).toMatchObject({
      id: 'NEW.1', name: '1#风机启动', dataType: 'bool', access: 'rw', deviceId: 'mb-1',
    })
    expect(added.address).toBeUndefined()
    expect(added.alarm).toBeUndefined()
    expect(preview.catalog.tags.find((item) => item.id === 'AH01.1QF.status')).toEqual(demoCatalog.tags[2])

    const second = run(preview.catalog, basicHeaders, [
      ['T02.Temp1', 'T02 主变油温', '', '', '', ''],
      ['NEW.1', '1#风机启动', '', 'bool', 'rw', 'mb-1'],
      ['NEW.2', '2#风机启动', '', 'float', 'ro', 'sim-1'],
      ['T02.Temp2', 'T02 绕组温度', '℃', '', '', ''],
    ])
    expect(second.preview.counts).toMatchObject({ added: 0, modified: 0, unchanged: 4, errors: 0 })
    expect(second.preview.catalog.tags).toHaveLength(5)
  })

  it('空白单元格保留原值，0 与 false 有效，前导零按文本保留', () => {
    const catalog: TagsJson = {
      schemaVersion: '1.0',
      devices: [{ id: 'sim-1', protocol: 'simulator', enabled: true }],
      tags: [
        {
          id: '001', name: '原名称', dataType: 'bool', access: 'ro', deviceId: 'sim-1',
          initialValue: true, alarm: { enabled: false }, history: { enabled: false },
        },
        {
          id: '002', name: '零值信号', dataType: 'float32', access: 'ro', deviceId: 'sim-1', initialValue: 0,
        },
      ],
    }
    const { preview } = run(catalog, ['信号编号', '信号名称', '初始值'], [
      ['001', '', false],
      ['002', '零值信号', '0'],
    ])

    expect(preview.applicable).toBe(true)
    const first = tag(preview.catalog, '001')!
    expect(first.id).toBe('001')
    expect(first.name).toBe('原名称')
    expect(first.initialValue).toBe(false)
    expect(tag(preview.catalog, '002')!.initialValue).toBe(0)
    expect(preview.counts).toMatchObject({ modified: 1, unchanged: 1 })
  })

  it('编号为 Excel 数字时提示前导零风险，但不擅自补零', () => {
    const { preview } = run(demoCatalog, basicHeaders, [
      [7, '数字编号', 'V', 'float', 'ro', 'sim-1'],
    ])
    expect(tag(preview.catalog, '7')).toBeDefined()
    expect(preview.rows[0].warnings.map((issue) => issue.code)).toContain('ID_NUMERIC')
    expect(preview.applicable).toBe(true)
  })

  it('普通表格的单引号、首尾空格与全角数字均参与编号匹配', () => {
    const original = demoCatalog.tags[0]
    const ids = ['001', "'001", ' 001 ', '００１', '1']
    const catalog = { ...demoCatalog, tags: ids.map((id) => ({ ...original, id, name: id })) }
    const { preview } = run(catalog, ['信号编号', '信号名称', '分组'], [
      ["'001", '  单引号点的新名称  ', "'=原始分组"],
      [' 001 ', '空格点的新名称', null],
      ['００１', '全角点的新名称', null],
    ])

    expect(preview.applicable).toBe(true)
    expect(preview.counts).toMatchObject({ added: 0, modified: 3, errors: 0 })
    expect(preview.catalog.tags.map(({ id, name }) => [id, name])).toEqual([
      ['001', '001'], ["'001", '  单引号点的新名称  '],
      [' 001 ', '空格点的新名称'], ['００１', '全角点的新名称'], ['1', '1'],
    ])
    expect(tag(preview.catalog, "'001")?.group).toBe("'=原始分组")
  })

  it('原型键与 constructor 作为普通编号处理，不污染对象原型', () => {
    const { preview } = run(demoCatalog, basicHeaders, [
      ['__proto__', '原型名', '', 'bool', 'ro', 'sim-1'],
      ['constructor', '构造名', '', 'bool', 'ro', 'sim-1'],
    ])
    expect(preview.applicable).toBe(true)
    expect(tag(preview.catalog, '__proto__')?.name).toBe('原型名')
    expect(tag(preview.catalog, 'constructor')?.name).toBe('构造名')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(Object.getPrototypeOf(tag(preview.catalog, '__proto__'))).toBe(Object.prototype)
  })

  it('嵌套地址、报警与历史按字段合并，不整块替换', () => {
    const { preview } = run(demoCatalog, [
      '信号编号', 'S7地址', 'Modbus偏移', '报警高限', '历史死区',
    ], [
      ['T02.Temp1', 'DB1.DBW20', '500', '90', '0.2'],
    ])
    expect(preview.errors).toEqual([])
    const changed = tag(preview.catalog, 'T02.Temp1')!
    expect(changed.address?.s7?.spec).toBe('DB1.DBW20')
    expect(changed.address?.modbus).toEqual({
      area: 'inputRegister', offset: 500, byteOrder: 'ABCD', scale: 0.1, bias: 0,
    })
    expect(changed.alarm).toMatchObject({
      enabled: true, hh: 95, h: 90, l: null, priority: 'medium', deadband: 0.5,
    })
    expect(changed.history).toEqual({ enabled: true, mode: 'cov', deadband: 0.2, retentionDays: 180 })
    expect(changed.name).toBe('T02 上层油温')
    expect(preview.rows[0].changes.map((change) => change.field)).toEqual([
      's7Spec', 'modbusOffset', 'alarmH', 'historyDeadband',
    ])
  })

  it('跨分组重名按编号区分，大小写不同视为不同信号', () => {
    const { preview } = run(demoCatalog, basicHeaders, [
      ['t02.temp1', '同名信号', '', 'float', 'ro', 'sim-1'],
      ['T02.Temp2', '同名信号', '', '', '', ''],
    ])
    expect(preview.applicable).toBe(true)
    expect(preview.counts.added).toBe(1)
    expect(tag(preview.catalog, 't02.temp1')?.name).toBe('同名信号')
    expect(tag(preview.catalog, 'T02.Temp1')?.name).toBe('T02 上层油温')
    expect(tag(preview.catalog, 'T02.Temp2')?.name).toBe('同名信号')
  })
})

describe('Modbus 规则、区域与十六进制', () => {
  const headers = ['信号编号', '信号名称', '数据类型', '读写权限', '设备编号', 'Modbus区域', 'Modbus地址', 'Modbus偏移']

  it('40001 仅在明确选择 4xxxx 区编号时解释为保持寄存器偏移 0', () => {
    const parsed = run(demoCatalog, headers, [
      ['NEW.40001', '压力', 'float', 'ro', 'sim-1', '保持寄存器', '40001', ''],
    ], { modbusMode: 'modbus-area' }).preview
    expect(parsed.applicable).toBe(true)
    expect(tag(parsed.catalog, 'NEW.40001')?.address?.modbus).toEqual({
      area: 'holdingRegister', offset: 0,
    })
    expect(parsed.rows[0].changes.find((change) => change.field === 'modbusOffset')?.detail)
      .toContain('40001')

    const offsetMode = run(demoCatalog, headers, [
      ['NEW.40001', '压力', 'float', 'ro', 'sim-1', '保持寄存器', '40001', ''],
    ], { modbusMode: 'offset' }).preview
    expect(offsetMode.applicable).toBe(true)
    expect(tag(offsetMode.catalog, 'NEW.40001')?.address?.modbus).toEqual({
      area: 'holdingRegister', offset: 40001,
    })

    const overflow = run(demoCatalog, headers, [
      ['NEW.70001', '越界', 'float', 'ro', 'sim-1', '保持寄存器', '70001', ''],
    ], { modbusMode: 'offset' }).preview
    expect(overflow.applicable).toBe(false)
    expect(overflow.errors[0].code).toBe('INVALID_MODBUS_ADDRESS')
    expect(tag(overflow.catalog, 'NEW.70001')).toBeUndefined()
  })

  it('零基偏移列接受 0x8000 与 16#8000，统一保存为 32768', () => {
    for (const raw of ['0x8000', '16#8000']) {
      const parsed = run(demoCatalog, headers, [
        ['NEW.8000', '倍福信号', 'uint16', 'ro', 'sim-1', 'Digital outputs (coils)', '', raw],
      ]).preview
      expect(parsed.applicable).toBe(true)
      expect(tag(parsed.catalog, 'NEW.8000')?.address?.modbus).toEqual({
        area: 'coil', offset: 32768,
      })
    }
  })

  it('未选区域时不把 0x8000 自动套成某个区', () => {
    const parsed = run(demoCatalog, headers, [
      ['NEW.8000', '倍福信号', 'uint16', 'ro', 'sim-1', '', '', '0x8000'],
    ]).preview
    expect(parsed.applicable).toBe(false)
    expect(parsed.errors[0].code).toBe('MODBUS_AREA_REQUIRED')
    expect(tag(parsed.catalog, 'NEW.8000')).toBeUndefined()
  })

  it('非零基规则遇到十六进制报错且不双重换算', () => {
    const parsed = run(demoCatalog, headers, [
      ['NEW.8000', '倍福信号', 'uint16', 'ro', 'sim-1', '', '0x8000', ''],
    ], { modbusMode: 'modbus-area' }).preview
    expect(parsed.applicable).toBe(false)
    expect(parsed.errors[0].code).toBe('INVALID_MODBUS_ADDRESS')
    expect(parsed.errors[0].message).toContain('二次换算')
    expect(tag(parsed.catalog, 'NEW.8000')).toBeUndefined()
  })

  it('0x10000 越界并阻止整批应用', () => {
    const parsed = run(demoCatalog, headers, [
      ['NEW.OVER', '越界', 'uint16', 'ro', 'sim-1', '线圈', '', '0x10000'],
    ]).preview
    expect(parsed.applicable).toBe(false)
    expect(parsed.errors[0].code).toBe('INVALID_MODBUS_OFFSET')
    expect(parsed.errors[0].message).toContain('0xFFFF')
  })

  it('倍福区域名称按明确选择映射，输出寄存器即保持寄存器', () => {
    const parsed = run(demoCatalog, headers, [
      ['NEW.DI', '离散输入', 'bool', 'ro', 'sim-1', 'Digital inputs', '', '16'],
      ['NEW.DO', '线圈', 'bool', 'rw', 'sim-1', 'Digital outputs (coils)', '', '17'],
      ['NEW.IR', '输入寄存器', 'uint16', 'ro', 'sim-1', 'Input registers', '', '18'],
      ['NEW.OR', '输出寄存器', 'uint16', 'ro', 'sim-1', 'Output registers', '', '19'],
    ]).preview
    expect(parsed.applicable).toBe(true)
    expect(tag(parsed.catalog, 'NEW.DI')?.address?.modbus?.area).toBe('discreteInput')
    expect(tag(parsed.catalog, 'NEW.DO')?.address?.modbus?.area).toBe('coil')
    expect(tag(parsed.catalog, 'NEW.IR')?.address?.modbus?.area).toBe('inputRegister')
    expect(tag(parsed.catalog, 'NEW.OR')?.address?.modbus?.area).toBe('holdingRegister')
  })

  it('接受实际倍福 CSV 的英文类型、0x/16# 偏移与 ABCD 字节序', () => {
    const beckhoffHeaders = [
      '信号编号', '信号名称', '设备编号', '数据类型', '读写权限', '分组', '单位',
      '初始值', 'Modbus 区域', 'Modbus 偏移', '字节序',
    ]
    const beckhoff = run(demoCatalog, beckhoffHeaders, [
      ['BCDEMO.Run', '模拟风机运行', 'sim-1', 'bool', 'ro', 'BCDEMO', '', 'FALSE', 'discreteInput', '0x8000', ''],
      ['BCDEMO.Temp', '模拟温度', 'sim-1', 'float', 'ro', 'BCDEMO', '℃', '25', 'inputRegister', '0x8000', 'ABCD'],
      ['BCDEMO.Speed', '模拟转速', 'sim-1', 'uint16', 'ro', 'BCDEMO', 'rpm', '1500', 'inputRegister', '0x8002', 'ABCD'],
      ['BCDEMO.Count', '模拟累计件数', 'sim-1', 'uint32', 'ro', 'BCDEMO', '件', '123456', 'inputRegister', '0x8003', 'ABCD'],
      ['BCDEMO.Mixed', '混合大小写字节序', 'sim-1', 'float', 'ro', 'BCDEMO', '', '1', 'Input registers', '0x8004', 'aBcD'],
    ]).preview
    expect(beckhoff.applicable).toBe(true)
    expect(beckhoff.errors).toEqual([])
    expect(beckhoff.counts.added).toBe(5)
    expect(tag(beckhoff.catalog, 'BCDEMO.Run')?.address?.modbus).toEqual({ area: 'discreteInput', offset: 32768 })
    expect(tag(beckhoff.catalog, 'BCDEMO.Temp')).toMatchObject({
      dataType: 'float32', initialValue: 25,
      address: { modbus: { area: 'inputRegister', offset: 32768, byteOrder: 'ABCD' } },
    })
    expect(tag(beckhoff.catalog, 'BCDEMO.Mixed')?.address?.modbus).toEqual({
      area: 'inputRegister', offset: 32772, byteOrder: 'ABCD',
    })

    const twincat = run(demoCatalog, beckhoffHeaders, [
      ['BCDEMO.Run', '模拟风机运行', 'sim-1', 'BOOL', 'ro', 'BCDEMO', '', 'FALSE', 'Digital inputs', '16#8000', ''],
      ['BCDEMO.Temp', '模拟温度', 'sim-1', 'REAL', 'ro', 'BCDEMO', '℃', '25', 'Input registers', '16#8000', 'ABCD'],
      ['BCDEMO.Speed', '模拟转速', 'sim-1', 'UINT', 'ro', 'BCDEMO', 'rpm', '1500', 'Input registers', '16#8002', 'ABCD'],
      ['BCDEMO.Count', '模拟累计件数', 'sim-1', 'UDINT', 'ro', 'BCDEMO', '件', '123456', 'Input registers', '16#8003', 'ABCD'],
    ]).preview
    expect(twincat.applicable).toBe(true)
    expect(twincat.errors).toEqual([])
    expect(tag(twincat.catalog, 'BCDEMO.Temp')).toMatchObject({
      dataType: 'float32', address: { modbus: { area: 'inputRegister', offset: 32768, byteOrder: 'ABCD' } },
    })
    expect(tag(twincat.catalog, 'BCDEMO.Speed')?.dataType).toBe('uint16')
    expect(tag(twincat.catalog, 'BCDEMO.Count')?.dataType).toBe('uint32')
  })
})

describe('错误定位、阻断与警告', () => {
  it('重复编号标记两行并阻止整批应用', () => {
    const { preview } = run(demoCatalog, basicHeaders, [
      ['DUP.1', '第一次', '', 'bool', 'ro', 'sim-1'],
      ['DUP.1', '第二次', '', 'bool', 'ro', 'sim-1'],
    ])
    expect(preview.applicable).toBe(false)
    expect(preview.rows.every((row) => row.status === 'error')).toBe(true)
    expect(preview.errors.filter((issue) => issue.code === 'DUPLICATE_ID')).toHaveLength(2)
    expect(tag(preview.catalog, 'DUP.1')).toBeUndefined()
    expect(preview.counts.added).toBe(0)
  })

  it('未知设备、非法类型与缺必填字段阻止应用', () => {
    const unknown = run(demoCatalog, basicHeaders, [
      ['ERR.1', '未知设备', '', 'bool', 'ro', 'no-such-device'],
    ]).preview
    expect(unknown.applicable).toBe(false)
    expect(unknown.errors[0].code).toBe('UNKNOWN_DEVICE')

    const badType = run(demoCatalog, basicHeaders, [
      ['ERR.2', '字节类型', '', 'BYTE', 'ro', 'sim-1'],
    ]).preview
    expect(badType.applicable).toBe(false)
    expect(badType.errors[0].code).toBe('INVALID_DATA_TYPE')
    expect(badType.errors[0].message).toContain('不会按位宽静默强转')

    const missing = run(demoCatalog, ['信号编号', '信号名称'], [
      ['ERR.3', '缺类型权限设备'],
    ]).preview
    expect(missing.applicable).toBe(false)
    const codes = missing.errors.map((issue) => issue.code)
    expect(codes).toEqual(expect.arrayContaining(['MISSING_DATA_TYPE', 'MISSING_ACCESS', 'MISSING_DEVICE']))
  })

  it('错误使用源行号与列名，不把数组下标当行号', () => {
    const parsed = sheet(['信号编号', '数据类型', '读写权限', '设备编号'], [
      ['ERR.ROW', 'NOT_A_TYPE', 'ro', 'sim-1'],
    ])
    parsed.rows[0].rowNumber = 2
    parsed.rows[1].rowNumber = 10
    const preview = buildTagImportPreview({
      catalog: demoCatalog, rows: parsed.rows, headerRowIndex: 0, mapping: autoMapping(parsed.rows),
    })
    expect(preview.errors[0].rowNumber).toBe(10)
    expect(preview.errors[0].column).toBe('数据类型')
  })

  it('非法 S7 地址阻止，符号寻址仅警告；警告不阻止应用', () => {
    const invalid = run(demoCatalog, ['信号编号', 'S7地址'], [
      ['T02.Temp1', 'DB2.DBX1.9'],
    ]).preview
    expect(invalid.applicable).toBe(false)
    expect(invalid.errors[0].code).toBe('INVALID_S7_ADDRESS')

    const symbolic = run(demoCatalog, ['信号编号', 'S7地址'], [
      ['T02.Temp1', 'Motor.Ready'],
    ]).preview
    expect(symbolic.applicable).toBe(true)
    expect(symbolic.warnings[0].code).toBe('S7_ADDRESS_UNVERIFIED')
    expect(tag(symbolic.catalog, 'T02.Temp1')?.address?.s7?.spec).toBe('Motor.Ready')
  })

  it('阈值顺序与未配置触发条件给出警告但不阻断', () => {
    const parsed = run(demoCatalog, ['信号编号', '高高限', '高限'], [
      ['T02.Temp1', '80', '95'],
    ]).preview
    expect(parsed.applicable).toBe(true)
    expect(parsed.warnings.map((issue) => issue.code)).toContain('ALARM_ORDER')
  })

  it('默认值只补新增信号，不覆盖已有信号的空白', () => {
    const preview = run(demoCatalog, ['信号编号', '信号名称', '数据类型', 'Modbus偏移'], [
      ['T02.Temp1', '', '', '500'],
      ['NEW.DEFAULT', '默认值新信号', 'int16', '6'],
    ], { deviceId: 'mb-1', access: 'ro', modbusArea: 'coil', modbusMode: 'offset' }).preview
    expect(preview.applicable).toBe(true)
    expect(tag(preview.catalog, 'T02.Temp1')?.deviceId).toBe('sim-1')
    expect(tag(preview.catalog, 'T02.Temp1')?.access).toBe('ro')
    expect(tag(preview.catalog, 'T02.Temp1')?.address?.modbus).toMatchObject({
      area: 'inputRegister', offset: 500,
    })
    const added = tag(preview.catalog, 'NEW.DEFAULT')!
    expect(added).toMatchObject({ deviceId: 'mb-1', access: 'ro', dataType: 'int16' })
    expect(added.address?.modbus).toMatchObject({ area: 'coil', offset: 6 })
  })

  it('无效的统一默认设备明确报错', () => {
    const preview = run(demoCatalog, ['信号编号', '信号名称', '数据类型'], [
      ['NEW.BAD', '无效默认', 'bool'],
    ], { deviceId: 'missing', access: 'ro' }).preview
    expect(preview.applicable).toBe(false)
    expect(preview.errors.map((issue) => issue.code)).toContain('DEFAULT_DEVICE_UNKNOWN')
  })

  it('无效初始值、权限与报警/历史缺少启用开关均报错', () => {
    const initial = run(demoCatalog, ['信号编号', '数据类型', '初始值'], [
      ['T02.Temp1', 'float', '12abc'],
    ]).preview
    expect(initial.errors[0].code).toBe('INVALID_INITIAL_VALUE')

    const formula = run(demoCatalog, ['信号编号', '数据类型', '初始值'], [
      ['T02.Temp1', 'float', '=1+1'],
    ]).preview
    expect(formula.errors[0].code).toBe('INVALID_INITIAL_VALUE')
    expect(formula.errors[0].message).toContain('不会执行公式')

    const range = run(demoCatalog, ['信号编号', '数据类型', '初始值'], [
      ['T02.Temp1', 'uint16', '-1'],
    ]).preview
    expect(range.errors[0].message).toContain('uint16')

    const access = run(demoCatalog, ['信号编号', '读写权限'], [
      ['T02.Temp1', '可写'],
    ]).preview
    expect(access.errors[0].code).toBe('INVALID_ACCESS')

    const alarm = run(demoCatalog, ['信号编号', '高限'], [
      ['T02.Temp1', '90'],
    ]).preview
    expect(alarm.errors).toEqual([])
    // 既有报警保留 enabled，因此单独改阈值是合法更新。
    expect(tag(alarm.catalog, 'T02.Temp1')?.alarm).toMatchObject({ enabled: true, h: 90 })

    const history = run(demoCatalog, ['信号编号', '历史模式'], [
      ['T02.Temp1', 'interval'],
    ]).preview
    expect(history.errors[0].code).toBe('HISTORY_INTERVAL_REQUIRED')
  })

  it('取消/错误预览不修改传入草稿', () => {
    const before = clone(demoCatalog)
    const { preview } = run(demoCatalog, basicHeaders, [
      ['NEW.1', '新信号', '', 'bool', 'ro', 'sim-1'],
      ['ERR.1', '坏行', '', 'BYTE', 'ro', 'sim-1'],
    ])
    expect(preview.applicable).toBe(false)
    expect(demoCatalog).toEqual(before)
  })
})
