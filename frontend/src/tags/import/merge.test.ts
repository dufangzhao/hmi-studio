import { describe, expect, it } from 'vitest'
import type { TagDefinition, TagsJson, TagSourceMeta } from '../../contracts'
import { autoMapping, clone, demoCatalog, sheet } from './fixtures'
import { buildTagImportPreview, reconcileImportedWritePolicy } from './merge'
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
  it('重复编号提示区分用户原表头和 TwinCAT 生成的表头', () => {
    const { rows } = sheet(['信号编号', '信号名称', '分组', '数据类型', '初始值'], [
      ['PLC.Temp', '温度信号', 'PLC', 'REAL', '25'],
      ['PLC.Temp', '温度信号', 'PLC', 'REAL', '25'],
    ])
    const input = { catalog: demoCatalog, rows, headerRowIndex: 0, mapping: autoMapping(rows),
      defaults: { deviceId: 'sim-1', access: 'ro' as const } }
    const file = buildTagImportPreview(input)
    const native = buildTagImportPreview({ ...input, twinCat: { preserveExisting: new Set() } })
    expect(file.errors.find(issue => issue.code === 'DUPLICATE_ID')?.column).toBe('信号编号')
    expect(native.errors.find(issue => issue.code === 'DUPLICATE_ID')).toMatchObject({
      column: '变量编号', message: expect.stringContaining('变量编号「PLC.Temp」'),
    })
  })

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
        ['NEW.8000', '倍福信号', 'uint16', 'ro', 'sim-1', 'Input registers', '', raw],
      ]).preview
      expect(parsed.applicable).toBe(true)
      expect(tag(parsed.catalog, 'NEW.8000')?.address?.modbus).toEqual({
        area: 'inputRegister', offset: 32768,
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

    const missing = run(demoCatalog, ['信号编号', '信号名称', '数据类型'], [
      ['ERR.3', '缺类型权限设备', ''],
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
    ], { deviceId: 'mb-1', access: 'ro', modbusArea: 'inputRegister', modbusMode: 'offset' }).preview
    expect(preview.applicable).toBe(true)
    expect(tag(preview.catalog, 'T02.Temp1')?.deviceId).toBe('sim-1')
    expect(tag(preview.catalog, 'T02.Temp1')?.access).toBe('ro')
    expect(tag(preview.catalog, 'T02.Temp1')?.address?.modbus).toMatchObject({
      area: 'inputRegister', offset: 500,
    })
    const added = tag(preview.catalog, 'NEW.DEFAULT')!
    expect(added).toMatchObject({ deviceId: 'mb-1', access: 'ro', dataType: 'int16' })
    expect(added.address?.modbus).toMatchObject({ area: 'inputRegister', offset: 6 })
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

describe('寄存器原始类型与地址补充', () => {
  const modbusCatalog: TagsJson = {
    schemaVersion: '1.0',
    devices: [
      { id: 'mb-1', protocol: 'modbus-tcp', enabled: true, modbus: { host: '127.0.0.1', port: 502, unitId: 1 } },
      { id: 'sim-1', protocol: 'simulator', enabled: true },
    ],
    tags: [
      {
        id: 'A', name: 'A', dataType: 'float32', access: 'ro', deviceId: 'mb-1',
        address: { modbus: { area: 'inputRegister', offset: 10, byteOrder: 'ABCD' } },
      },
      {
        id: 'B', name: 'B', dataType: 'uint16', access: 'ro', deviceId: 'mb-1',
        address: { modbus: { area: 'inputRegister', offset: 20, rawType: 'uint16', byteOrder: 'ABCD' } },
      },
    ],
  }
  const fullHeaders = [
    '信号编号', '信号名称', '数据类型', '读写权限', '设备编号',
    'Modbus区域', 'Modbus偏移', '寄存器原始类型', '字节序',
  ]

  it('接受 UINT/REAL，空白保留旧值，显式“随信号类型”才清除', () => {
    const first = run(modbusCatalog, fullHeaders, [
      ['A', 'A', 'float', 'ro', 'mb-1', '', '', 'UINT', ''],
      ['C', 'C', 'float', 'ro', 'mb-1', 'Input registers', '30', 'REAL', 'ABCD'],
    ]).preview
    expect(first.applicable).toBe(true)
    expect(tag(first.catalog, 'A')?.address?.modbus?.rawType).toBe('uint16')
    expect(tag(first.catalog, 'A')?.address?.modbus?.offset).toBe(10)
    expect(tag(first.catalog, 'C')?.address?.modbus?.rawType).toBe('float32')
    expect(tag(first.catalog, 'C')?.address?.modbus?.byteOrder).toBe('ABCD')
    expect(tag(first.catalog, 'B')?.address?.modbus?.rawType).toBe('uint16')
    const change = first.rows[0].changes.find((item) => item.field === 'modbusRawType')
    expect(change?.after).toBe('uint16')
    expect(change?.detail).toContain('占用')

    const blank = run(first.catalog, fullHeaders, [
      ['A', 'A', 'float', 'ro', 'mb-1', '', '', '', ''],
    ]).preview
    expect(blank.applicable).toBe(true)
    expect(blank.counts.unchanged).toBe(1)
    expect(tag(blank.catalog, 'A')?.address?.modbus?.rawType).toBe('uint16')

    const cleared = run(first.catalog, fullHeaders, [
      ['A', 'A', 'float', 'ro', 'mb-1', '', '', '随信号类型', ''],
    ]).preview
    expect(cleared.applicable).toBe(true)
    expect(tag(cleared.catalog, 'A')?.address?.modbus?.rawType).toBeUndefined()
    expect(cleared.rows[0].changes.find((item) => item.field === 'modbusRawType')?.after).toBe('随变量类型')
  })

  it('拒绝不支持的原始类型与数字量区原始类型', () => {
    const lreal = run(modbusCatalog, fullHeaders, [
      ['A', 'A', 'float', 'ro', 'mb-1', '', '', 'LREAL', ''],
    ]).preview
    expect(lreal.applicable).toBe(false)
    expect(lreal.errors[0].code).toBe('INVALID_MODBUS_RAW_TYPE')
    expect(lreal.errors[0].message).toContain('暂不支持')

    const coil = run(modbusCatalog, fullHeaders, [
      ['B', 'B', 'bool', 'ro', 'mb-1', '线圈', '5', 'UINT', ''],
    ]).preview
    expect(coil.applicable).toBe(false)
    expect(coil.errors.some((item) => item.code === 'INVALID_MODBUS_RAW_TYPE')).toBe(true)
  })

  it('数字量区的非 bool 与非恒等换算被明确拦截', () => {
    const type = run(modbusCatalog, fullHeaders, [
      ['A', 'A', 'float', 'ro', 'mb-1', '线圈', '5', '', ''],
    ]).preview
    expect(type.applicable).toBe(false)
    expect(type.errors.some((item) => item.code === 'MODBUS_DATA_TYPE')).toBe(true)

    const scale = run(modbusCatalog, [
      '信号编号', 'Modbus区域', 'Modbus偏移', '比例', '偏置',
    ], [
      ['B', '离散输入', '6', '0.5', '1'],
    ]).preview
    expect(scale.applicable).toBe(false)
    expect(scale.errors.some((item) => item.code === 'MODBUS_SCALE')).toBe(true)
    expect(scale.errors.some((item) => item.code === 'MODBUS_BIAS')).toBe(true)
  })

  it('32 位值跨过 65535 时阻止整批应用', () => {
    const preview = run(modbusCatalog, fullHeaders, [
      ['A', 'A', 'float', 'ro', 'mb-1', 'Input registers', '65535', 'UDINT', 'ABCD'],
    ]).preview
    expect(preview.applicable).toBe(false)
    expect(preview.errors.some((item) => item.code === 'MODBUS_OFFSET'
      && item.message.includes('65535'))).toBe(true)
  })

  it('补充地址表只改已匹配编号，未匹配不新建信号并给出明确说明', () => {
    const catalog: TagsJson = {
      schemaVersion: '1.0',
      devices: modbusCatalog.devices,
      tags: modbusCatalog.tags.map((item) => ({ ...item, address: undefined })),
    }
    const headers = ['信号编号', 'Modbus区域', 'Modbus偏移', '寄存器原始类型']
    const preview = run(catalog, headers, [
      ['A', 'Input registers', '100', 'UINT'],
      ['B', '', '', ''],
      ['MISSING.1', 'Input registers', '200', 'UINT'],
    ]).preview
    expect(preview.applicable).toBe(false)
    expect(preview.catalog.tags).toHaveLength(2)
    expect(tag(preview.catalog, 'MISSING.1')).toBeUndefined()
    expect(tag(preview.catalog, 'A')?.address?.modbus).toMatchObject({
      area: 'inputRegister', offset: 100, rawType: 'uint16',
    })
    expect(preview.rows.find((row) => row.id === 'MISSING.1')?.errors)
      .toEqual([expect.objectContaining({ code: 'UNMATCHED_ID', message: expect.stringContaining('不会自动新建变量') })])
    expect(preview.summary).toMatchObject({ matched: 2, pendingAddress: 1, unmatched: 1, conflicts: 0 })
  })

  it('寄存器原始类型与 S7 地址互不影响，同名信号仍按完整编号区分', () => {
    const catalog: TagsJson = {
      schemaVersion: '1.0',
      devices: modbusCatalog.devices,
      tags: [
        {
          id: 'A', name: '同名信号', dataType: 'float32', access: 'ro', deviceId: 'mb-1',
          address: {
            s7: { spec: 'DB1.DBW6' },
            modbus: { area: 'inputRegister', offset: 10, byteOrder: 'ABCD' },
          },
        },
        {
          id: 'B', name: '同名信号', dataType: 'uint16', access: 'ro', deviceId: 'mb-1',
          address: { modbus: { area: 'inputRegister', offset: 20, rawType: 'uint16', byteOrder: 'ABCD' } },
        },
      ],
    }
    const s7Only = run(catalog, ['信号编号', 'S7地址'], [
      ['A', 'DB2.DBX0.0'],
    ]).preview
    expect(tag(s7Only.catalog, 'A')?.address?.s7?.spec).toBe('DB2.DBX0.0')
    expect(tag(s7Only.catalog, 'A')?.address?.modbus).toEqual(catalog.tags[0].address!.modbus)
    expect(tag(s7Only.catalog, 'B')?.name).toBe('同名信号')

    const rawOnly = run(catalog, ['信号编号', '寄存器原始类型'], [
      ['A', 'REAL'],
    ]).preview
    expect(tag(rawOnly.catalog, 'A')?.address?.modbus?.rawType).toBe('float32')
    expect(tag(rawOnly.catalog, 'A')?.address?.s7?.spec).toBe('DB1.DBW6')
    expect(tag(rawOnly.catalog, 'B')?.address?.modbus?.rawType).toBe('uint16')
    expect(tag(rawOnly.catalog, 'B')?.name).toBe('同名信号')
  })

  it('同一变量分两步合并地址与原始类型，第三步无变化', () => {    const catalog: TagsJson = {
      schemaVersion: '1.0',
      devices: modbusCatalog.devices,
      tags: [{ id: 'A', name: 'A', dataType: 'float32', access: 'ro', deviceId: 'mb-1' }],
    }
    const first = run(catalog, ['信号编号', 'Modbus区域', 'Modbus偏移'], [
      ['A', 'Input registers', '100'],
    ]).preview
    expect(first.applicable).toBe(true)
    expect(tag(first.catalog, 'A')?.address?.modbus).toEqual({
      area: 'inputRegister', offset: 100,
    })

    const second = run(first.catalog, ['信号编号', '寄存器原始类型', '字节序'], [
      ['A', 'UINT', 'ABCD'],
    ]).preview
    expect(second.applicable).toBe(true)
    expect(tag(second.catalog, 'A')?.address?.modbus).toEqual({
      area: 'inputRegister', offset: 100, rawType: 'uint16', byteOrder: 'ABCD',
    })

    const third = run(second.catalog, ['信号编号', '寄存器原始类型', '字节序'], [
      ['A', 'UINT', 'ABCD'],
    ]).preview
    expect(third.counts).toMatchObject({ modified: 0, unchanged: 1, errors: 0 })
  })

  it('同设备同区域重叠提示双方编号、范围和源行，跨区同偏移不冲突', () => {
    const catalog: TagsJson = {
      schemaVersion: '1.0',
      devices: modbusCatalog.devices,
      tags: [
        {
          id: 'A', name: 'A', dataType: 'float32', access: 'ro', deviceId: 'mb-1',
          address: { modbus: { area: 'inputRegister', offset: 100, rawType: 'float32', byteOrder: 'ABCD' } },
        },
        {
          id: 'B', name: 'B', dataType: 'uint16', access: 'ro', deviceId: 'mb-1',
          address: { modbus: { area: 'inputRegister', offset: 101, rawType: 'uint16', byteOrder: 'ABCD' } },
        },
        {
          id: 'C', name: 'C', dataType: 'float32', access: 'ro', deviceId: 'mb-1',
          address: { modbus: { area: 'holdingRegister', offset: 100, rawType: 'float32', byteOrder: 'ABCD' } },
        },
      ],
    }
    const preview = run(catalog, fullHeaders, [
      ['A', 'A 改名', 'float', 'ro', 'mb-1', '', '', '', ''],
      ['C', 'C 改名', 'float', 'ro', 'mb-1', '', '', '', ''],
    ]).preview
    expect(preview.applicable).toBe(true)
    expect(preview.summary.conflicts).toBe(1)
    const warning = preview.rows.find((row) => row.id === 'A')?.warnings
      .find((item) => item.code === 'MODBUS_OVERLAP')
    expect(warning?.message).toContain('地址重叠')
    expect(warning?.message).toContain('A')
    expect(warning?.message).toContain('B')
    expect(warning?.message).toContain('100–101')
    expect(warning?.message).toContain('101')
    expect(warning?.message).toContain('源表第 2 行')
    expect(warning?.message).toContain('现有变量')
    expect(preview.rows.find((row) => row.id === 'C')?.warnings.some(
      (item) => item.code === 'MODBUS_OVERLAP',
    )).toBe(false)
  })

  it('无法确定寄存器宽度时仍检查已知起点，但不推测下一个地址', () => {
    const headers = ['信号编号', '数据类型', 'Modbus偏移']
    const unknownWidth = structuredClone(modbusCatalog)
    unknownWidth.tags[0].dataType = 'float64'
    const same = run(unknownWidth, headers, [['A', 'double', 33000], ['B', 'uint16', 33000]]).preview
    expect(same.applicable).toBe(true)
    expect(same.summary.conflicts).toBe(1)
    for (const row of same.rows) {
      const message = row.warnings.find(issue => issue.code === 'MODBUS_OVERLAP')?.message
      expect(message).toContain('33000')
      expect(message).toContain('源表第 2 行')
      expect(message).toContain('源表第 3 行')
    }
    const adjacent = run(unknownWidth, headers, [['A', 'double', 33000], ['B', 'uint16', 33001]]).preview
    expect(adjacent.summary.conflicts).toBe(0)
  })

  it('重导相同地址表仍显示冲突，不把无变化计为修改，也不报告表外冲突', () => {
    const headers = ['信号编号', 'Modbus偏移']
    const first = run(modbusCatalog, headers, [['B', 11]]).preview
    expect(first.summary.conflicts).toBe(1)
    const repeat = run(first.catalog, headers, [['B', 11]]).preview
    expect(repeat.counts).toMatchObject({ added: 0, modified: 0, unchanged: 1 })
    expect(repeat.summary.conflicts).toBe(1)
    expect(repeat.rows[0].warnings.find(issue => issue.code === 'MODBUS_OVERLAP')?.message).toContain('现有变量')
    expect(repeat.catalog).toEqual(first.catalog)
    const unrelated = run(first.catalog, basicHeaders, [['C', '新信号', '', 'bool', 'ro', 'sim-1']]).preview
    expect(unrelated.summary.conflicts).toBe(0)
  })

  it('移动模拟预留地址时提示可能与相邻信号重叠，未确认跨度不计作实际冲突', () => {
    const catalog: TagsJson = {
      ...modbusCatalog,
      tags: [
        { id: 'Temp', name: '温度', deviceId: 'sim-1', dataType: 'float32', access: 'ro',
          address: { modbus: { area: 'inputRegister', offset: 32768 } } },
        { id: 'Speed', name: '转速', deviceId: 'sim-1', dataType: 'uint16', access: 'ro',
          address: { modbus: { area: 'inputRegister', offset: 32771 } } },
      ],
    }
    const preview = run(catalog, ['信号编号', 'Modbus偏移'], [['Temp', 32770]]).preview
    expect(preview.applicable).toBe(true)
    expect(preview.summary.conflicts).toBe(0)
    expect(preview.rows[0].warnings.some(issue => issue.message.includes('可能与相邻变量重叠'))).toBe(true)
    expect(tag(preview.catalog, 'Temp')?.address?.modbus).toEqual({ area: 'inputRegister', offset: 32770 })
  })

  it('未触碰的旧预留地址不产生重叠警告', () => {
    const tags: TagDefinition[] = Array.from({ length: 6 }, (_, index) => ({
      id: `GEN.WindingTemp${index + 1}`,
      name: `绕组温度 ${index + 1}`,
      dataType: 'float32',
      access: 'ro',
      deviceId: 'sim-1',
      address: { modbus: { area: 'inputRegister', offset: 420 + index, byteOrder: 'ABCD', scale: 0.1, bias: 0 } },
    }))
    const catalog: TagsJson = {
      schemaVersion: '1.0',
      devices: modbusCatalog.devices,
      tags,
    }
    const preview = run(catalog, ['信号编号', '信号名称'], [
      ['GEN.WindingTemp1', '绕组温度 1（改名）'],
    ]).preview
    expect(preview.applicable).toBe(true)
    expect(preview.summary.conflicts).toBe(0)
    expect(preview.warnings.filter((item) => item.code === 'MODBUS_OVERLAP')).toEqual([])
  })
})

describe('点表归属和重导保护', () => {
  it('ADS 类型冲突用短名核对，保留原表中的类型、名称和地址', () => {
    const headers = [...basicHeaders, 'ADS 变量路径', 'ADS 原始类型']
    const catalog: TagsJson = {
      schemaVersion: '1.0',
      devices: [{ id: 'plc', protocol: 'beckhoff-ads', enabled: true, ads: { amsNetId: 'local', adsPort: 851 } }],
      tags: [],
    }
    const row = ['A', 'float64 温度', '℃', 'float64', 'ro', 'plc', 'GVL.Temp']
    const { parsed, preview } = run(catalog, headers, [[...row, 'REAL']])
    expect(preview.applicable).toBe(false)
    expect(preview.errors).toContainEqual(expect.objectContaining({
      code: 'ADS_TYPE_CONFLICT', message: expect.stringMatching(/REAL.*\bfloat\b.*\bdouble\b/),
    }))
    expect(parsed.rows[1].cells).toEqual([...row, 'REAL'])
    const fixed = run(catalog, headers, [[...row, 'LREAL']]).preview
    expect(fixed.applicable).toBe(true)
    expect(fixed.rows[0].changes.find(change => change.field === 'dataType')?.after).toBe('double')
    expect(fixed.catalog.tags[0]).toMatchObject({
      name: 'float64 温度', dataType: 'float64', address: { ads: { symbolPath: 'GVL.Temp', rawType: 'LREAL' } },
    })
  })

  it('锁定来源时，即使取消列映射也阻断跨源行，并保护其他来源已有的同编号变量', () => {
    const parsed = sheet(['信号编号', '信号名称', '数据类型', '读写权限', 'deviceId'], [
      ['foreign', '来自文件', 'REAL', 'ro', 'sim-1'],
      ['T02.Temp1', '已有同编号', 'REAL', 'ro', ''],
      ['local', '本地', 'REAL', 'ro', ''],
    ])
    const preview = buildTagImportPreview({ catalog: demoCatalog, rows: parsed.rows, lockedDeviceId: 'mb-1',
      mapping: { 0: 'id', 1: 'name', 2: 'dataType', 3: 'access', 4: null }, headerRowIndex: 0 })
    expect(preview.applicable).toBe(false)
    expect(preview.errors.map(item => item.code)).toEqual(['SOURCE_CONFLICT', 'SOURCE_CONFLICT'])
    expect(preview.errors[0].message).toContain('全部变量')
    expect(preview.catalog.tags[0]).toEqual(demoCatalog.tags[0])
    expect(preview.catalog.tags.at(-1)?.deviceId).toBe('mb-1')
  })

  it('重导已有编号的不同类型时保留原变量且明确阻断', () => {
    const preview = run(demoCatalog, basicHeaders, [['T02.Temp1', '新名', 'kW', 'double', 'ro', 'sim-1']]).preview
    expect(preview.applicable).toBe(false)
    expect(preview.errors[0].message).toContain('类型冲突')
    expect(preview.catalog.tags).toEqual(demoCatalog.tags)
  })
})

describe('重导已有变量时保留来源元数据', () => {
  const sourceMeta: TagSourceMeta = {
    origin: 'tmc',
    symbolPath: 'MAIN.Axis[1].Speed',
    rawType: 'LREAL',
    plcProject: 'Untitled3_TC3',
    rawComment: '  转速  ',
    arrayBounds: '[1..3]',
    syncedAt: '2026-12-17T18:00:00Z',
    status: 'active',
  }

  function catalogWithSource(): TagsJson {
    return {
      schemaVersion: '1.0',
      devices: [
        { id: 'plc', protocol: 'beckhoff-ads', enabled: true, ads: { amsNetId: 'local', adsPort: 851 } },
        { id: 'sim-1', protocol: 'simulator', enabled: true },
      ],
      tags: [
        {
          id: 'MAIN.Speed', name: '主轴转速', group: '主轴', dataType: 'float64', access: 'ro',
          deviceId: 'plc', unit: 'rpm', format: '0.0', initialValue: 1500,
          address: { ads: { symbolPath: 'MAIN.Speed', rawType: 'LREAL' } },
          sourceMeta: { ...sourceMeta },
          alarm: { enabled: true, h: 3000 },
          history: { enabled: true, mode: 'cov' },
        },
        {
          id: 'MAIN.Word', name: '状态字', dataType: 'uint16', access: 'ro', deviceId: 'plc',
          address: { ads: { symbolPath: 'MAIN.Word', rawType: 'WORD' } },
          sourceMeta: { origin: 'ads-online', symbolPath: 'MAIN.Word', rawType: 'WORD', symbolVersion: 7 },
        },
        {
          id: 'MAIN.Label', name: '标签', dataType: 'string', access: 'ro', deviceId: 'plc',
          address: { ads: { symbolPath: 'MAIN.Label', rawType: 'STRING(32)', stringLength: 32 } },
          sourceMeta: { origin: 'tmc', symbolPath: 'MAIN.Label', rawType: 'STRING(32)', status: 'missing' },
        },
        {
          id: 'SIM.Temp', name: '模拟温度', group: '模拟', dataType: 'float32', access: 'ro',
          deviceId: 'sim-1', unit: '℃', initialValue: 25,
          sourceMeta: { origin: 'tmc', symbolPath: 'SIM.Temp', rawType: 'REAL', status: 'missing' },
        },
        {
          id: 'LEGACY.Temp', name: '旧表温度', dataType: 'float32', access: 'ro', deviceId: 'sim-1',
        },
      ],
    }
  }

  it('只按编号改中文名称时保留来源元数据深拷贝', () => {
    const catalog = catalogWithSource()
    const original = tag(catalog, 'MAIN.Speed')!
    const { preview } = run(catalog, ['信号编号', '信号名称'], [
      ['MAIN.Speed', '主轴转速（改名）'],
    ])
    expect(preview.applicable).toBe(true)
    expect(preview.counts).toMatchObject({ modified: 1, unchanged: 0, errors: 0 })
    const updated = tag(preview.catalog, 'MAIN.Speed')!
    expect(updated.name).toBe('主轴转速（改名）')
    expect(updated.sourceMeta).toEqual(sourceMeta)
    expect(updated.sourceMeta).not.toBe(original.sourceMeta)
    expect(original.sourceMeta).toEqual(sourceMeta)
    expect(tag(preview.catalog, 'MAIN.Word')?.sourceMeta).toEqual(catalog.tags[1].sourceMeta)
    expect(tag(preview.catalog, 'MAIN.Label')?.sourceMeta).toEqual(catalog.tags[2].sourceMeta)
    expect(tag(preview.catalog, 'SIM.Temp')?.sourceMeta).toEqual(catalog.tags[3].sourceMeta)
  })

  it('非身份字段更新保留来源，换数据源或 ADS 地址身份不继承', () => {
    const catalog = catalogWithSource()
    const nonIdentity = run(catalog, [
      '信号编号', '信号名称', '分组', '单位', '显示格式', '读写权限', '初始值', '高限', '历史死区',
    ], [
      ['MAIN.Speed', '主轴转速（新）', '主轴/主传动', 'r/min', '0.00', 'rw', '1600', '3100', '0.2'],
    ]).preview
    expect(nonIdentity.applicable).toBe(true)
    const changed = tag(nonIdentity.catalog, 'MAIN.Speed')!
    expect(changed).toMatchObject({
      name: '主轴转速（新）', group: '主轴/主传动', unit: 'r/min', format: '0.00',
      access: 'rw', initialValue: 1600,
    })
    expect(changed.alarm?.h).toBe(3100)
    expect(changed.history?.deadband).toBe(0.2)
    expect(changed.sourceMeta).toEqual(sourceMeta)

    const movedSymbol = run(catalog, ['信号编号', 'ADS 变量路径'], [
      ['MAIN.Speed', 'MAIN.Speed2'],
    ]).preview
    expect(movedSymbol.applicable).toBe(true)
    expect(tag(movedSymbol.catalog, 'MAIN.Speed')?.address?.ads?.symbolPath).toBe('MAIN.Speed2')
    expect(tag(movedSymbol.catalog, 'MAIN.Speed')).not.toHaveProperty('sourceMeta')

    const changedRawType = run(catalog, ['信号编号', 'ADS 原始类型'], [
      ['MAIN.Word', 'UINT'],
    ]).preview
    expect(changedRawType.applicable).toBe(true)
    expect(tag(changedRawType.catalog, 'MAIN.Word')?.address?.ads?.rawType).toBe('UINT')
    expect(tag(changedRawType.catalog, 'MAIN.Word')).not.toHaveProperty('sourceMeta')

    const changedLength = run(catalog, ['信号编号', 'ADS 字符串长度'], [
      ['MAIN.Label', '64'],
    ]).preview
    expect(changedLength.applicable).toBe(true)
    expect(tag(changedLength.catalog, 'MAIN.Label')?.address?.ads?.stringLength).toBe(64)
    expect(tag(changedLength.catalog, 'MAIN.Label')).not.toHaveProperty('sourceMeta')

    const changedDevice = run(catalog, basicHeaders, [
      ['MAIN.Speed', '主轴转速', 'rpm', 'float64', 'ro', 'sim-1'],
    ]).preview
    expect(changedDevice.applicable).toBe(false)
    expect(changedDevice.errors.some((issue) => issue.code === 'SOURCE_CONFLICT')).toBe(true)
    expect(tag(changedDevice.catalog, 'MAIN.Speed')?.sourceMeta).toEqual(sourceMeta)
  })

  it('纯模拟变量与无来源旧表按原规则处理，新增不继承来源', () => {
    const catalog = catalogWithSource()
    const simulator = run(catalog, ['信号编号', '信号名称', '单位'], [
      ['SIM.Temp', '模拟温度（新）', 'K'],
    ]).preview
    expect(simulator.applicable).toBe(true)
    expect(tag(simulator.catalog, 'SIM.Temp')).toMatchObject({
      name: '模拟温度（新）', unit: 'K',
    })
    expect(tag(simulator.catalog, 'SIM.Temp')?.sourceMeta).toEqual(catalog.tags[3].sourceMeta)

    const legacy = run(catalog, ['信号编号', '信号名称'], [
      ['LEGACY.Temp', '旧表温度（改名）'],
    ]).preview
    expect(legacy.applicable).toBe(true)
    expect(tag(legacy.catalog, 'LEGACY.Temp')?.name).toBe('旧表温度（改名）')
    expect(tag(legacy.catalog, 'LEGACY.Temp')).not.toHaveProperty('sourceMeta')

    const added = run(catalog, [
      '信号编号', '信号名称', '数据类型', '读写权限', '设备编号', 'ADS 变量路径', 'ADS 原始类型',
    ], [
      ['NEW.ADS', '新增变量', 'float64', 'ro', 'plc', 'NEW.ADS', 'LREAL'],
    ]).preview
    expect(added.applicable).toBe(true)
    expect(tag(added.catalog, 'NEW.ADS')).not.toHaveProperty('sourceMeta')
  })
})

describe('重导保留写入安全策略与自动撤权', () => {
  function policyCatalog(): TagsJson {
    return {
      schemaVersion: '1.0',
      devices: [{ id: 'sim-1', protocol: 'simulator', enabled: true }],
      tags: [
        {
          id: 'T02.Temp1', name: 'T02 上层油温', dataType: 'float32', access: 'rw', deviceId: 'sim-1',
          unit: '℃', initialValue: 62.4,
          address: { s7: { spec: 'DB1.DBW10' } },
          allowWrite: true,
          writeLimits: { min: -5, max: 250, step: 0.5 },
          interlocks: ['T02.PressureOk', 'T02.BlockOk'],
          minWriteRole: 'engineer',
          permissives: [' remote,1 '],
        },
      ],
    }
  }

  it('重导更新名称与单位时完整保留 allowWrite、writeLimits 与 interlocks', () => {
    const catalog = policyCatalog()
    const original = catalog.tags[0]
    const { preview } = run(catalog, ['信号编号', '信号名称', '单位'], [
      ['T02.Temp1', 'T02 上层油温（改）', 'K'],
    ])
    expect(preview.applicable).toBe(true)
    expect(preview.counts).toMatchObject({ added: 0, modified: 1, unchanged: 0, errors: 0, warnings: 0 })
    const updated = tag(preview.catalog, 'T02.Temp1')!
    expect(updated.name).toBe('T02 上层油温（改）')
    expect(updated.unit).toBe('K')
    expect(updated.allowWrite).toBe(true)
    expect(updated.writeLimits).toEqual({ min: -5, max: 250, step: 0.5 })
    expect(updated.interlocks).toEqual(['T02.PressureOk', 'T02.BlockOk'])
    expect(updated.writeLimits).not.toBe(original.writeLimits)
    expect(updated.interlocks).not.toBe(original.interlocks)
    expect(updated.minWriteRole).toBe('engineer')
    expect(updated.permissives).toEqual([' remote,1 '])
    expect(updated.permissives).not.toBe(original.permissives)
    expect(catalog).toEqual(policyCatalog())
  })

  it('重导更改物理地址时自动撤销 allowWrite 并输出告警，仍保留数值限幅与联锁', () => {
    const { preview } = run(policyCatalog(), ['信号编号', 'S7地址'], [
      ['T02.Temp1', 'DB1.DBW20'],
    ])
    expect(preview.applicable).toBe(true)
    expect(preview.counts).toMatchObject({ modified: 1, errors: 0 })
    const updated = tag(preview.catalog, 'T02.Temp1')!
    expect(updated.address?.s7?.spec).toBe('DB1.DBW20')
    expect(updated).not.toHaveProperty('allowWrite')
    expect(updated.writeLimits).toEqual({ min: -5, max: 250, step: 0.5 })
    expect(updated.interlocks).toEqual(['T02.PressureOk', 'T02.BlockOk'])
    const warning = preview.rows[0].warnings.find((issue) => issue.code === 'WRITE_POLICY_REVOKED')
    expect(warning).toMatchObject({ severity: 'warn', rowNumber: 2 })
    expect(warning?.message).toContain('物理地址已变更')
    expect(warning?.message).toContain('已自动清除')
    expect(warning?.message).toContain('allowWrite')
    expect(warning?.message).toContain('读写权限与写入策略')
    expect(preview.warnings.some((issue) => issue.code === 'WRITE_POLICY_REVOKED')).toBe(true)
    expect(preview.counts.warnings).toBeGreaterThanOrEqual(1)
  })

  it('重导将读写权限改为只读时撤销 allowWrite 并清除不兼容 writeLimits', () => {
    const { preview } = run(policyCatalog(), ['信号编号', '读写权限'], [
      ['T02.Temp1', 'ro'],
    ])
    expect(preview.applicable).toBe(true)
    expect(preview.counts).toMatchObject({ modified: 1, errors: 0 })
    const updated = tag(preview.catalog, 'T02.Temp1')!
    expect(updated.access).toBe('ro')
    expect(updated).not.toHaveProperty('allowWrite')
    expect(updated).not.toHaveProperty('writeLimits')
    expect(updated.interlocks).toEqual(['T02.PressureOk', 'T02.BlockOk'])
    const row = preview.rows[0]
    expect(row.warnings.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(['WRITE_LIMITS_CLEARED', 'WRITE_POLICY_REVOKED']),
    )
    const revoked = row.warnings.find((issue) => issue.code === 'WRITE_POLICY_REVOKED')
    expect(revoked?.message).toContain('读写权限（只读）已变更')
    expect(revoked?.message).toContain('已自动清除')
    expect(row.warnings.find((issue) => issue.code === 'WRITE_LIMITS_CLEARED')?.message).toContain('writeLimits')
  })

  it('数据类型改为 bool/string 或数据源变化时撤权并清理失效限幅（直接验证提交规则）', () => {
    const existing: TagDefinition = policyCatalog().tags[0]
    const base = {
      id: existing.id, name: existing.name, access: existing.access, deviceId: existing.deviceId,
      address: { s7: { spec: 'DB1.DBW10' } },
    }
    const boolResult = reconcileImportedWritePolicy(
      existing,
      { ...base, dataType: 'bool', initialValue: true },
      { protocol: 'simulator' },
    )
    expect(boolResult.allowWrite).toBeUndefined()
    expect(boolResult.writeLimits).toBeUndefined()
    expect(boolResult.interlocks).toEqual(['T02.PressureOk', 'T02.BlockOk'])
    expect(boolResult.warnings.map((warning) => warning.code)).toEqual([
      'WRITE_LIMITS_CLEARED', 'WRITE_POLICY_REVOKED',
    ])
    expect(boolResult.warnings[0].message).toContain('bool')
    expect(boolResult.warnings[1].message).toContain('数据类型已变更')
    expect(boolResult.warnings[1].message).toContain('已自动清除')

    const stringResult = reconcileImportedWritePolicy(
      existing,
      { ...base, dataType: 'string', initialValue: null },
      { protocol: 'simulator' },
    )
    expect(stringResult.allowWrite).toBeUndefined()
    expect(stringResult.writeLimits).toBeUndefined()
    expect(stringResult.warnings.map((warning) => warning.code)).toEqual([
      'WRITE_LIMITS_CLEARED', 'WRITE_POLICY_REVOKED',
    ])

    const deviceResult = reconcileImportedWritePolicy(
      existing,
      { ...base, dataType: 'float32', deviceId: 'sim-2', initialValue: 62.4 },
      { protocol: 'simulator' },
    )
    expect(deviceResult.allowWrite).toBeUndefined()
    expect(deviceResult.writeLimits).toEqual({ min: -5, max: 250, step: 0.5 })
    expect(deviceResult.warnings.map((warning) => warning.code)).toEqual(['WRITE_POLICY_REVOKED'])
    expect(deviceResult.warnings[0].message).toContain('数据源已变更')

    const blockedType = run(policyCatalog(), ['信号编号', '数据类型'], [['T02.Temp1', 'bool']]).preview
    expect(blockedType.applicable).toBe(false)
    expect(blockedType.errors.some((issue) => issue.code === 'DATA_TYPE_CHANGED')).toBe(true)
    expect(tag(blockedType.catalog, 'T02.Temp1')).toMatchObject({
      dataType: 'float32', allowWrite: true, writeLimits: { min: -5, max: 250, step: 0.5 },
    })
  })
})

describe('最低操作角色、许可条件与联锁点位导入', () => {
  const policyHeaders = [
    '信号编号', '信号名称', '数据类型', '读写权限', '设备编号',
    '最低操作角色', '许可条件', '联锁点位',
  ]

  function restrictedCatalog(): TagsJson {
    return {
      schemaVersion: '1.0',
      devices: [{ id: 'sim-1', protocol: 'simulator', enabled: true }],
      tags: [{
        id: 'CMD.1', name: '合闸命令', dataType: 'bool', access: 'rw', deviceId: 'sim-1',
        allowWrite: true,
        minWriteRole: 'engineer',
        permissives: [' remote,1 ', 'PERM,2'],
        interlocks: ['BLOCK.1', 'BLOCK.2'],
      }],
    }
  }

  function freshCatalog(): TagsJson {
    return {
      schemaVersion: '1.0',
      devices: [{ id: 'sim-1', protocol: 'simulator', enabled: true }],
      tags: [],
    }
  }

  it('新增信号恢复角色、许可与联锁，保留逗号空格原文；空数组不落字段', () => {
    const { preview } = run(freshCatalog(), policyHeaders, [
      ['NEW.CMD', '新命令', 'bool', 'rw', 'sim-1', 'admin', '[" remote,1 ","Gate, 2"]', '["BLOCK.1","A B"]'],
      ['NEW.NONE', '无限制', 'bool', 'rw', 'sim-1', '', '[]', '[]'],
      ['NEW.OP', '显式缺省角色', 'bool', 'rw', 'sim-1', 'operator', '', ''],
    ])
    expect(preview.applicable).toBe(true)
    expect(preview.errors).toEqual([])
    expect(tag(preview.catalog, 'NEW.CMD')).toMatchObject({
      minWriteRole: 'admin',
      permissives: [' remote,1 ', 'Gate, 2'],
      interlocks: ['BLOCK.1', 'A B'],
    })
    const none = tag(preview.catalog, 'NEW.NONE')!
    expect(none).not.toHaveProperty('minWriteRole')
    expect(none).not.toHaveProperty('permissives')
    expect(none).not.toHaveProperty('interlocks')
    expect(tag(preview.catalog, 'NEW.OP')?.minWriteRole).toBe('operator')
  })

  it('许可与联锁按编号原文比较，不因可见空格或逗号相同而误判冲突', () => {
    const preview = run(freshCatalog(), policyHeaders, [
      ['NEW.DISTINCT', '不同编号', 'bool', 'rw', 'sim-1', '', '[" remote,1 "]', '["remote,1"]'],
    ]).preview
    expect(preview.applicable).toBe(true)
    expect(tag(preview.catalog, 'NEW.DISTINCT')?.permissives).toEqual([' remote,1 '])
    expect(tag(preview.catalog, 'NEW.DISTINCT')?.interlocks).toEqual(['remote,1'])
  })

  it.each([
    ['非法角色', 'viewer', '["A"]', '["B"]', 'INVALID_MIN_WRITE_ROLE'],
    ['许可 JSON 非数组', '', '{"a":1}', '', 'INVALID_PERMISSIVES'],
    ['许可含非字符串项', '', '["A",1]', '', 'INVALID_PERMISSIVES'],
    ['许可空白编号', '', '["   "]', '', 'INVALID_PERMISSIVES'],
    ['许可重复编号', '', '["A","A"]', '', 'INVALID_PERMISSIVES'],
    ['许可非法 JSON', '', '[A]', '', 'INVALID_PERMISSIVES'],
    ['联锁 JSON 非数组', '', '', '"BLOCK"', 'INVALID_INTERLOCKS'],
    ['联锁含非字符串项', '', '', '["A",null]', 'INVALID_INTERLOCKS'],
    ['联锁空白编号', '', '', '["\uFEFF"]', 'INVALID_INTERLOCKS'],
    ['联锁重复编号', '', '', '["X","X"]', 'INVALID_INTERLOCKS'],
    ['同一编号既许可又联锁', '', '["A, B"]', '["A, B"]', 'POLICY_CONDITION_CONFLICT'],
  ])('%s时明确阻断且不写入候选点表', (_name, role, permissives, interlocks, code) => {
    const { preview } = run(freshCatalog(), policyHeaders, [
      ['NEW.BAD', '坏行', 'bool', 'rw', 'sim-1', role, permissives, interlocks],
    ])
    expect(preview.applicable).toBe(false)
    expect(preview.errors.map((issue) => issue.code)).toContain(code)
    expect(preview.catalog.tags).toEqual([])
  })

  it('重导空白策略单元格保留原限制，allowWrite 语义不变', () => {
    const catalog = restrictedCatalog()
    const original = clone(catalog)
    const { preview } = run(catalog, policyHeaders, [
      ['CMD.1', '合闸命令（改）', 'bool', 'rw', 'sim-1', '', '', ''],
    ])
    expect(preview.applicable).toBe(true)
    expect(preview.counts).toMatchObject({ modified: 1, errors: 0 })
    const updated = tag(preview.catalog, 'CMD.1')!
    expect(updated).toMatchObject({
      name: '合闸命令（改）',
      allowWrite: true,
      minWriteRole: 'engineer',
      permissives: [' remote,1 ', 'PERM,2'],
      interlocks: ['BLOCK.1', 'BLOCK.2'],
    })
    expect(updated.permissives).not.toBe(original.tags[0].permissives)
    expect(updated.interlocks).not.toBe(original.tags[0].interlocks)
    expect(catalog).toEqual(original)
  })

  it('已有信号可提高角色并补充许可/联锁，显式降低或删减会阻断并提示变量属性', () => {
    const escalation = run(restrictedCatalog(), policyHeaders, [
      ['CMD.1', '', 'bool', '', '', 'admin', '[" remote,1 ","PERM,2","PERM,3"]', '["BLOCK.1","BLOCK.2","BLOCK.3"]'],
    ]).preview
    expect(escalation.applicable).toBe(true)
    expect(escalation.counts).toMatchObject({ modified: 1, errors: 0 })
    expect(tag(escalation.catalog, 'CMD.1')).toMatchObject({
      allowWrite: true,
      minWriteRole: 'admin',
      permissives: [' remote,1 ', 'PERM,2', 'PERM,3'],
      interlocks: ['BLOCK.1', 'BLOCK.2', 'BLOCK.3'],
    })

    const catalog = restrictedCatalog()
    const original = clone(catalog)
    const downgrade = run(catalog, policyHeaders, [
      ['CMD.1', '', 'bool', '', '', 'operator', '', ''],
    ]).preview
    expect(downgrade.applicable).toBe(false)
    const roleIssue = downgrade.errors.find((issue) => issue.code === 'MIN_WRITE_ROLE_DOWNGRADE')
    expect(roleIssue?.message).toContain('变量属性')
    expect(roleIssue?.message).toContain('engineer')
    expect(roleIssue?.message).toContain('operator')
    expect(downgrade.catalog.tags[0].minWriteRole).toBe('engineer')

    const removePermissives = run(catalog, policyHeaders, [
      ['CMD.1', '', 'bool', '', '', '', '[" remote,1 "]', ''],
    ]).preview
    expect(removePermissives.applicable).toBe(false)
    expect(removePermissives.errors.find((issue) => issue.code === 'PERMISSIVES_REMOVAL_BLOCKED')?.message)
      .toContain('变量属性')
    expect(removePermissives.catalog.tags[0].permissives).toEqual([' remote,1 ', 'PERM,2'])

    const clearPermissives = run(catalog, policyHeaders, [
      ['CMD.1', '', 'bool', '', '', '', '[]', ''],
    ]).preview
    expect(clearPermissives.applicable).toBe(false)
    expect(clearPermissives.errors.some((issue) => issue.code === 'PERMISSIVES_REMOVAL_BLOCKED')).toBe(true)

    const removeInterlocks = run(catalog, policyHeaders, [
      ['CMD.1', '', 'bool', '', '', '', '', '["BLOCK.1"]'],
    ]).preview
    expect(removeInterlocks.applicable).toBe(false)
    expect(removeInterlocks.errors.find((issue) => issue.code === 'INTERLOCKS_REMOVAL_BLOCKED')?.message)
      .toContain('变量属性')
    expect(removeInterlocks.catalog.tags[0].interlocks).toEqual(['BLOCK.1', 'BLOCK.2'])
    expect(catalog).toEqual(original)
  })

  it('显式写回相同限制视为无变化；已有信号导入缺省 operator 不额外标记修改', () => {
    const same = run(restrictedCatalog(), policyHeaders, [
      ['CMD.1', '', 'bool', '', '', 'engineer', '[" remote,1 ","PERM,2"]', '["BLOCK.1","BLOCK.2"]'],
    ]).preview
    expect(same.applicable).toBe(true)
    expect(same.counts).toMatchObject({ unchanged: 1, modified: 0, errors: 0 })

    const catalog = restrictedCatalog()
    delete catalog.tags[0].minWriteRole
    const explicitDefault = run(catalog, policyHeaders, [
      ['CMD.1', '', 'bool', '', '', 'operator', '', ''],
    ]).preview
    expect(explicitDefault.applicable).toBe(true)
    expect(explicitDefault.counts).toMatchObject({ unchanged: 1, modified: 0, errors: 0 })
    expect(tag(explicitDefault.catalog, 'CMD.1')).not.toHaveProperty('minWriteRole')
  })

  it('已有联锁与通过表格新增的许可编号相同时也阻断', () => {
    const catalog = restrictedCatalog()
    catalog.tags[0].permissives = ['PERM,2']
    const { preview } = run(catalog, policyHeaders, [
      ['CMD.1', '', 'bool', '', '', '', '["PERM,2","BLOCK.1"]', ''],
    ])
    expect(preview.applicable).toBe(false)
    expect(preview.errors.find((issue) => issue.code === 'POLICY_CONDITION_CONFLICT')?.message)
      .toContain('变量属性')
    expect(preview.catalog.tags[0].permissives).toEqual(['PERM,2'])
  })
})

describe('Modbus 寄存器按位解析导入合并', () => {
  function bitCatalog(): TagsJson {
    return {
      schemaVersion: '1.0',
      devices: [
        { id: 'mb-1', protocol: 'modbus-tcp', enabled: true, modbus: { host: '127.0.0.1', port: 502, unitId: 1 } },
        { id: 'sim-1', protocol: 'simulator', enabled: true },
      ],
      tags: [
        {
          id: 'Bit3', name: '位3', dataType: 'bool', access: 'ro', deviceId: 'mb-1', initialValue: false,
          address: {
            modbus: {
              area: 'inputRegister', offset: 100, rawType: 'uint16', byteOrder: 'ABCD',
              scale: 1, bias: 0, bitOffset: 3,
            },
          },
        },
        {
          id: 'Word', name: '整字', dataType: 'uint16', access: 'ro', deviceId: 'mb-1', initialValue: 0,
          address: {
            modbus: { area: 'inputRegister', offset: 200, rawType: 'uint16', byteOrder: 'ABCD' },
          },
        },
      ],
    }
  }

  const bitHeaders = [
    '信号编号', '信号名称', '数据类型', '读写权限', '设备编号',
    'Modbus区域', 'Modbus偏移', '位偏移', '寄存器原始类型', '字节序',
  ]

  it('adds a new bit tag with 0–15 bitOffset and occupancy detail', () => {
    const preview = run(bitCatalog(), bitHeaders, [
      ['NEW.Bit15', '新位15', 'bool', 'ro', 'mb-1', 'Input registers', '300', '15', 'UINT', 'ABCD'],
    ]).preview
    expect(preview.applicable).toBe(true)
    expect(preview.errors).toEqual([])
    expect(preview.counts.added).toBe(1)
    expect(tag(preview.catalog, 'NEW.Bit15')?.address?.modbus).toEqual({
      area: 'inputRegister', offset: 300, rawType: 'uint16', byteOrder: 'ABCD', bitOffset: 15,
    })
    const change = preview.rows[0].changes.find((item) => item.field === 'modbusBitOffset')
    expect(change).toMatchObject({ before: '—', after: '15' })
    expect(change?.detail).toContain('300.bit15（寄存器第 15 位）')
  })

  it('keeps an existing bitOffset when the cell is blank and updates it when filled', () => {
    const base = bitCatalog()
    const blank = run(base, ['信号编号', '信号名称', '位偏移'], [['Bit3', '位3改名', '']]).preview
    expect(blank.applicable).toBe(true)
    expect(blank.errors).toEqual([])
    expect(tag(blank.catalog, 'Bit3')).toMatchObject({
      name: '位3改名',
      address: { modbus: { offset: 100, bitOffset: 3 } },
    })

    const updated = run(base, ['信号编号', '位偏移'], [['Bit3', 4]]).preview
    expect(updated.applicable).toBe(true)
    expect(tag(updated.catalog, 'Bit3')?.address?.modbus).toMatchObject({
      area: 'inputRegister', offset: 100, rawType: 'uint16', byteOrder: 'ABCD', bitOffset: 4,
    })
    const change = updated.rows[0].changes.find((item) => item.field === 'modbusBitOffset')
    expect(change).toMatchObject({ before: '3', after: '4' })
    expect(change?.detail).toContain('100.bit4（寄存器第 4 位）')

    const zero = run(updated.catalog, ['信号编号', '位偏移'], [['Bit3', 0]]).preview
    expect(zero.applicable).toBe(true)
    expect(tag(zero.catalog, 'Bit3')?.address?.modbus?.bitOffset).toBe(0)
  })

  it.each(['-1', '16', '1.5', 'abc'])('rejects invalid bitOffset %j without changing the tag', (raw) => {
    const preview = run(bitCatalog(), ['信号编号', '位偏移'], [['Bit3', raw]]).preview
    expect(preview.applicable).toBe(false)
    expect(preview.errors).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'INVALID_MODBUS_BIT_OFFSET',
      field: 'modbusBitOffset',
    }))
    expect(tag(preview.catalog, 'Bit3')?.address?.modbus?.bitOffset).toBe(3)
  })

  it('rejects bitOffset on bit areas and bitOffset without a Modbus address', () => {
    const bitArea = run(bitCatalog(), ['信号编号', 'Modbus区域', 'Modbus偏移', '位偏移'], [
      ['Bit3', '线圈', '5', '3'],
    ]).preview
    expect(bitArea.applicable).toBe(false)
    expect(bitArea.errors).toContainEqual(expect.objectContaining({
      code: 'INVALID_MODBUS_BIT_OFFSET', field: 'modbusBitOffset',
    }))

    const noAddress = run(bitCatalog(), [
      '信号编号', '信号名称', '数据类型', '读写权限', '设备编号', '位偏移',
    ], [
      ['NEW.NOADDR', '无地址', 'bool', 'ro', 'mb-1', '3'],
    ]).preview
    expect(noAddress.applicable).toBe(false)
    expect(noAddress.errors).toContainEqual(expect.objectContaining({
      code: 'MODBUS_INCOMPLETE', field: 'modbusBitOffset',
    }))
  })

  it('allows sharing one register across different bitOffsets and reports same-bit / word-bit conflicts', () => {
    const shared = run(bitCatalog(), bitHeaders, [
      ['Bit5', '位5', 'bool', 'ro', 'mb-1', 'Input registers', '100', '5', 'UINT', 'ABCD'],
    ]).preview
    expect(shared.applicable).toBe(true)
    expect(shared.errors).toEqual([])
    expect(shared.summary.conflicts).toBe(0)
    expect(shared.warnings.filter((item) => item.code === 'MODBUS_OVERLAP')).toEqual([])
    expect(tag(shared.catalog, 'Bit5')?.address?.modbus).toMatchObject({ offset: 100, bitOffset: 5 })

    const duplicate = run(bitCatalog(), bitHeaders, [
      ['Bit3Copy', '重复位', 'bool', 'ro', 'mb-1', 'Input registers', '100', '3', 'UINT', 'ABCD'],
    ]).preview
    expect(duplicate.applicable).toBe(true)
    expect(duplicate.summary.conflicts).toBe(1)
    const duplicateWarning = duplicate.rows[0].warnings.find((item) => item.code === 'MODBUS_OVERLAP')
    expect(duplicateWarning?.message).toContain('在 100.bit3 位重复')
    expect(duplicateWarning?.message).toContain('Bit3Copy')

    const wordConflict = run(bitCatalog(), bitHeaders, [
      ['Bit7', '位7', 'bool', 'ro', 'mb-1', 'Input registers', '200', '7', 'UINT', 'ABCD'],
    ]).preview
    expect(wordConflict.applicable).toBe(true)
    expect(wordConflict.summary.conflicts).toBe(1)
    const wordWarning = wordConflict.rows[0].warnings.find((item) => item.code === 'MODBUS_OVERLAP')
    expect(wordWarning?.message).toContain('Word')
    expect(wordWarning?.message).toContain('Bit7')
    expect(wordWarning?.message).toContain('200.bit7')
  })

  it('clears a stale bitOffset when moving a tag to a bit area', () => {
    const moved = run(bitCatalog(), ['信号编号', 'Modbus区域', 'Modbus偏移'], [
      ['Bit3', '线圈', '5'],
    ]).preview
    expect(moved.applicable).toBe(true)
    expect(tag(moved.catalog, 'Bit3')?.address?.modbus?.bitOffset).toBeUndefined()
    expect(tag(moved.catalog, 'Bit3')?.address?.modbus?.rawType).toBeUndefined()
    const change = moved.rows[0].changes.find((item) => item.field === 'modbusBitOffset')
    expect(change?.detail).toContain('已随区域切换清除')
  })

  it('revokes allowWrite when a tag gains a bitOffset or is already a register bit', () => {
    const existing: TagDefinition = {
      id: 'BIT.W', name: '位写', dataType: 'bool', access: 'rw', deviceId: 'mb-1', allowWrite: true,
      address: {
        modbus: {
          area: 'holdingRegister', offset: 100, rawType: 'uint16', writeFunc: 'fc06', bitOffset: 3,
        },
      },
    }
    const direct = reconcileImportedWritePolicy(
      existing,
      { ...existing, name: '位写改名' },
      { protocol: 'modbus-tcp' },
    )
    expect(direct.allowWrite).toBeUndefined()
    expect(direct.warnings.map((warning) => warning.code)).toContain('WRITE_POLICY_REVOKED')

    const catalog = bitCatalog()
    catalog.tags.push({
      id: 'Writable', name: '可写', dataType: 'bool', access: 'rw', deviceId: 'mb-1', allowWrite: true,
      address: {
        modbus: { area: 'holdingRegister', offset: 50, rawType: 'uint16', byteOrder: 'ABCD' },
      },
    })
    const preview = run(catalog, bitHeaders, [
      ['Writable', '', 'bool', 'rw', 'mb-1', 'Output registers', '50', '3', 'UINT', 'ABCD'],
    ]).preview
    expect(preview.applicable).toBe(true)
    expect(tag(preview.catalog, 'Writable')).not.toHaveProperty('allowWrite')
    expect(preview.rows[0].warnings.map((item) => item.code)).toContain('WRITE_POLICY_REVOKED')
    expect(preview.rows[0].warnings.find((item) => item.code === 'WRITE_POLICY_REVOKED')?.message)
      .toContain('allowWrite')
  })

  it('blocks bitOffset combined with write-only access on add and access-only update', () => {
    const added = run(bitCatalog(), bitHeaders, [
      ['NEW.BitWo', '只写位', 'bool', 'wo', 'mb-1', '保持寄存器', '32768', '3', 'UINT', 'ABCD'],
    ]).preview
    expect(added.applicable).toBe(false)
    expect(added.errors).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI011',
      field: 'modbusBitOffset',
      message: expect.stringContaining('寄存器按位解析（bitOffset）不支持只写（wo）点位'),
    }))
    expect(added.rows[0].errors.some((issue) => issue.code === 'HMI011')).toBe(true)
    expect(added.errors.some((issue) => issue.message.includes('请改为只读（ro）或清除位偏移'))).toBe(true)
    expect(tag(added.catalog, 'NEW.BitWo')).toBeUndefined()

    const updated = run(bitCatalog(), ['信号编号', '读写权限'], [['Bit3', 'wo']]).preview
    expect(updated.applicable).toBe(false)
    expect(updated.errors).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'HMI011',
      field: 'modbusBitOffset',
    }))
    expect(updated.rows[0].errors.some((issue) => issue.code === 'HMI011')).toBe(true)
    expect(tag(updated.catalog, 'Bit3')?.access).toBe('ro')
    expect(tag(updated.catalog, 'Bit3')?.address?.modbus?.bitOffset).toBe(3)
  })

  it('allows bitOffset tags once access is read-only or the point moves to a coil', () => {
    const woCatalog = bitCatalog()
    woCatalog.tags[0].access = 'wo'
    const readOnly = run(woCatalog, ['信号编号', '信号名称', '读写权限'], [
      ['Bit3', '位3只读', 'ro'],
    ]).preview
    expect(readOnly.applicable).toBe(true)
    expect(readOnly.errors).toEqual([])
    expect(tag(readOnly.catalog, 'Bit3')).toMatchObject({
      name: '位3只读',
      access: 'ro',
      address: { modbus: { offset: 100, bitOffset: 3 } },
    })

    const coil = run(bitCatalog(), ['信号编号', '读写权限', 'Modbus区域', 'Modbus偏移'], [
      ['Bit3', 'wo', '线圈', '5'],
    ]).preview
    expect(coil.applicable).toBe(true)
    expect(coil.errors).toEqual([])
    expect(tag(coil.catalog, 'Bit3')).toMatchObject({
      access: 'wo',
      address: { modbus: { area: 'coil', offset: 5 } },
    })
    expect(tag(coil.catalog, 'Bit3')?.address?.modbus?.bitOffset).toBeUndefined()
  })

  it('blocks writable access on read-only Modbus areas on add and access-only update', () => {
    const added = run(bitCatalog(), bitHeaders, [
      ['NEW.RoAreaRw', '只读区读写', 'int16', 'rw', 'mb-1', 'Input registers', '32770', '', 'INT', 'ABCD'],
    ]).preview
    expect(added.applicable).toBe(false)
    expect(added.errors).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'MODBUS_AREA',
      field: 'modbusArea',
      message: expect.stringContaining('离散输入和输入寄存器为 Modbus 只读区'),
    }))

    const accessOnly = run(bitCatalog(), ['信号编号', '读写权限'], [['Bit3', 'rw']]).preview
    expect(accessOnly.applicable).toBe(false)
    expect(accessOnly.errors).toContainEqual(expect.objectContaining({
      severity: 'error',
      code: 'MODBUS_AREA',
      field: 'modbusArea',
    }))
    expect(tag(accessOnly.catalog, 'Bit3')?.access).toBe('ro')
  })
})
