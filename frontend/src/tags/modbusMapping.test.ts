import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { TagsJson } from '../contracts'
import type { EditableDevice, EditableTag } from './tagDraft'
import {
  describeModbusOverlap, findModbusOverlaps, modbusAddressProblems, modbusOccupancy, rawTypeLabel,
} from './modbusMapping'
import { describeModbusAddress } from './tagAddress'

const simDevice: EditableDevice = { id: 'sim-1', protocol: 'simulator', enabled: true }
const modbusDevice: EditableDevice = {
  id: 'mb-1', protocol: 'modbus-tcp', enabled: true,
  modbus: { host: '127.0.0.1', port: 502, unitId: 1 },
}

function tag(over: Partial<EditableTag> & Pick<EditableTag, 'id'>): EditableTag {
  return {
    name: over.id, dataType: 'float32', access: 'ro', deviceId: 'mb-1',
    ...over,
  }
}

describe('寄存器占用范围', () => {
  it('显式 rawType 决定宽度：16 位占 1 个寄存器，32 位占 2 个', () => {
    const one = modbusOccupancy({ area: 'inputRegister', offset: 32770, rawType: 'uint16' }, 'float32', modbusDevice)
    expect(one).toMatchObject({ width: 1, start: 32770, end: 32770, reservation: false })
    expect(one.rangeText).toBe('32770（1 个寄存器）')

    const two = modbusOccupancy({ area: 'inputRegister', offset: 32768, rawType: 'float32' }, 'float32', modbusDevice)
    expect(two).toMatchObject({ width: 2, start: 32768, end: 32769 })
    expect(two.rangeText).toBe('32768–32769（2 个寄存器）')
  })

  it('未写 rawType 的旧预留地址只确认起点，不凭画面类型猜两个字', () => {
    const reservation = modbusOccupancy({ area: 'inputRegister', offset: 420 }, 'float32', simDevice)
    expect(reservation).toMatchObject({ reservation: true, width: 2, start: 420, end: 420 })
    expect(reservation.rangeText).toBe('起点 420（跨度未确认）')

    // 同一地址在明确的 Modbus 设备上按画面类型读取，占两个字。
    const modbus = modbusOccupancy({ area: 'inputRegister', offset: 420 }, 'float32', modbusDevice)
    expect(modbus).toMatchObject({ reservation: false, start: 420, end: 421 })
  })

  it('数字量区按位，不配置原始类型；float64 无 rawType 时无法确定宽度', () => {
    const bit = modbusOccupancy({ area: 'coil', offset: 33 }, 'bool', simDevice)
    expect(bit).toMatchObject({ width: 1, unit: '位', start: 33, end: 33, reservation: false })
    expect(bit.rangeText).toBe('33（1 个位）')

    const unsupported = modbusOccupancy({ area: 'inputRegister', offset: 9 }, 'float64', modbusDevice)
    expect(unsupported.unsupported).toBe(true)
    expect(unsupported.width).toBe(0)
    expect(unsupported.rangeText).toContain('类型不支持')
  })

  it('界面与导出统一显示 float 短名', () => {
    expect(rawTypeLabel('float32')).toBe('float')
    expect(rawTypeLabel('uint16')).toBe('uint16')
  })
})

describe('地址合法性', () => {
  it('65535 起点的 32 位值越界，65534 可以占满末地址', () => {
    const over = modbusAddressProblems({
      address: { area: 'inputRegister', offset: 65535, rawType: 'float32', byteOrder: 'ABCD' },
      dataType: 'float32',
      device: modbusDevice,
    })
    expect(over).toContainEqual(expect.objectContaining({ field: 'offset', severity: 'error' }))
    expect(over.find((item) => item.field === 'offset')?.message).toContain('65535')

    const edge = modbusAddressProblems({
      address: { area: 'inputRegister', offset: 65534, rawType: 'float32', byteOrder: 'ABCD' },
      dataType: 'float32',
      device: modbusDevice,
    })
    expect(edge.filter((item) => item.severity === 'error')).toEqual([])
  })

  it('数字量区只接受 bool，且不能设置 rawType、比例或偏置', () => {
    const rawType = modbusAddressProblems({
      address: { area: 'coil', offset: 1, rawType: 'uint16' },
      dataType: 'bool',
      device: modbusDevice,
    })
    expect(rawType).toContainEqual(expect.objectContaining({ field: 'rawType', severity: 'error' }))

    const type = modbusAddressProblems({
      address: { area: 'discreteInput', offset: 1 },
      dataType: 'float32',
      device: modbusDevice,
    })
    expect(type).toContainEqual(expect.objectContaining({
      field: 'dataType', severity: 'error', message: expect.stringContaining('当前画面类型是 float。'),
    }))

    const scaled = modbusAddressProblems({
      address: { area: 'coil', offset: 1, scale: 0.5, bias: 1 },
      dataType: 'bool',
      device: modbusDevice,
    })
    expect(scaled.map((item) => item.field)).toEqual(expect.arrayContaining(['scale', 'bias']))
    expect(scaled.every((item) => item.severity === 'error')).toBe(true)
  })

  it('读写或只写变量禁止使用离散输入与输入寄存器，只读变量允许全部四个区域', () => {
    for (const access of ['rw', 'wo'] as const) {
      expect(modbusAddressProblems({
        address: { area: 'inputRegister', offset: 10, rawType: 'int16', byteOrder: 'ABCD' },
        dataType: 'int16',
        access,
        device: modbusDevice,
      })).toContainEqual(expect.objectContaining({
        field: 'area',
        severity: 'error',
        message: expect.stringContaining('离散输入和输入寄存器为 Modbus 只读区'),
      }))

      expect(modbusAddressProblems({
        address: { area: 'discreteInput', offset: 10 },
        dataType: 'bool',
        access,
        device: modbusDevice,
      })).toContainEqual(expect.objectContaining({
        field: 'area',
        severity: 'error',
      }))
    }

    for (const [area, dataType, rawType] of [
      ['coil', 'bool', undefined],
      ['discreteInput', 'bool', undefined],
      ['holdingRegister', 'int16', 'int16'],
      ['inputRegister', 'int16', 'int16'],
    ] as const) {
      expect(modbusAddressProblems({
        address: { area, offset: 10, ...(rawType ? { rawType, byteOrder: 'ABCD' as const } : {}) },
        dataType,
        access: 'ro',
        device: modbusDevice,
      }).filter((item) => item.severity === 'error')).toEqual([])
    }

    // 非 Modbus 数据源上的旧预留输入寄存器地址不应阻断权限编辑
    expect(modbusAddressProblems({
      address: { area: 'inputRegister', offset: 420 },
      dataType: 'float32',
      access: 'rw',
      device: simDevice,
    }).filter((item) => item.severity === 'error')).toEqual([])
  })

  it('用 double 提示无法确定宽度，保留寄存器读取限制', () => {
    const problems = modbusAddressProblems({
      address: { area: 'holdingRegister', offset: 5 },
      dataType: 'float64',
      device: modbusDevice,
    })
    expect(problems).toContainEqual(expect.objectContaining({
      field: 'rawType', severity: 'warn', message: expect.stringContaining('画面类型 double 也不能确定寄存器宽度'),
    }))
  })

  it('寄存器里的 bool/string 只提示，不阻止旧工程保存', () => {
    for (const dataType of ['bool', 'string'] as const) {
      const problems = modbusAddressProblems({
        address: { area: 'holdingRegister', offset: 1, rawType: 'uint16', byteOrder: 'ABCD' },
        dataType,
        device: modbusDevice,
      })
      expect(problems.filter((item) => item.severity === 'error')).toEqual([])
      expect(problems).toContainEqual(expect.objectContaining({ field: 'dataType', severity: 'warn' }))
    }
  })

  it('两寄存器值未填字节序时提示核对，不补默认 ABCD', () => {
    const missing = modbusAddressProblems({
      address: { area: 'inputRegister', offset: 10, rawType: 'float32' },
      dataType: 'float32',
      device: modbusDevice,
    })
    expect(missing).toContainEqual(expect.objectContaining({ field: 'byteOrder', severity: 'warn' }))

    const confirmed = modbusAddressProblems({
      address: { area: 'inputRegister', offset: 10, rawType: 'float32', byteOrder: 'CDAB' },
      dataType: 'float32',
      device: modbusDevice,
    })
    expect(confirmed.some((item) => item.field === 'byteOrder')).toBe(false)
  })

  it('未明确 rawType 的预留地址只在读取建议中提示，不产生校验错误', () => {
    const advice = modbusAddressProblems({
      address: { area: 'inputRegister', offset: 420, byteOrder: 'ABCD' },
      dataType: 'float32',
      device: simDevice,
    })
    expect(advice).toContainEqual(expect.objectContaining({ field: 'rawType', severity: 'warn' }))

    const validation = modbusAddressProblems({
      address: { area: 'inputRegister', offset: 420, byteOrder: 'ABCD' },
      dataType: 'float32',
      device: simDevice,
      includeReadAdvice: false,
    })
    expect(validation).toEqual([])
  })

  it('整数原始值乘非整数比例时提示画面类型可能拒绝', () => {
    const problems = modbusAddressProblems({
      address: { area: 'inputRegister', offset: 1, rawType: 'uint16', scale: 0.1, byteOrder: 'ABCD' },
      dataType: 'int16',
      device: modbusDevice,
    })
    expect(problems).toContainEqual(expect.objectContaining({ field: 'scale', severity: 'warn' }))
  })
})

describe('重叠检测', () => {
  it('同设备同区域 32 位值占用到相邻起点时识别重叠，并显示双方编号与范围', () => {
    const tags = [
      tag({ id: 'A', address: { modbus: { area: 'inputRegister', offset: 100, rawType: 'float32', byteOrder: 'ABCD' } } }),
      tag({ id: 'B', dataType: 'uint16', address: { modbus: { area: 'inputRegister', offset: 101, rawType: 'uint16', byteOrder: 'ABCD' } } }),
    ]
    const overlaps = findModbusOverlaps(tags, [modbusDevice])
    expect(overlaps).toHaveLength(1)
    expect(overlaps[0]).toMatchObject({ firstId: 'A', secondId: 'B', start: 101, end: 101 })
    expect(overlaps[0].firstRange).toBe('100–101（2 个寄存器）')
    expect(overlaps[0].secondRange).toBe('101（1 个寄存器）')
    const message = describeModbusOverlap(overlaps[0], (id) => id === 'A' ? '源表第 2 行' : '现有信号')
    expect(message).toContain('地址重叠')
    expect(message).toContain('A')
    expect(message).toContain('B')
    expect(message).toContain('源表第 2 行')
    expect(message).toContain('不能用于本批采集')
  })

  it('跨设备、跨区域相同偏移合法；位区相邻起点不重叠', () => {
    const tags = [
      tag({ id: 'A', address: { modbus: { area: 'inputRegister', offset: 100, rawType: 'float32', byteOrder: 'ABCD' } } }),
      tag({ id: 'B', deviceId: 'sim-1', address: { modbus: { area: 'inputRegister', offset: 100, rawType: 'float32', byteOrder: 'ABCD' } } }),
      tag({ id: 'C', address: { modbus: { area: 'holdingRegister', offset: 100, rawType: 'float32', byteOrder: 'ABCD' } } }),
      tag({ id: 'D', dataType: 'bool', address: { modbus: { area: 'coil', offset: 5 } } }),
      tag({ id: 'E', dataType: 'bool', address: { modbus: { area: 'coil', offset: 6 } } }),
    ]
    expect(findModbusOverlaps(tags, [modbusDevice, simDevice])).toEqual([])
  })

  it('原 210 点工程的 420–425 旧预留不产生重叠', () => {
    const raw = readFileSync(new URL('../../../docs/examples/legacy-210-tags.json', import.meta.url), 'utf8')
    const catalog = JSON.parse(raw) as TagsJson
    expect(catalog.tags).toHaveLength(210)
    const overlaps = findModbusOverlaps(catalog.tags as EditableTag[], catalog.devices as EditableDevice[])
    expect(overlaps).toEqual([])
    const winding = catalog.tags.find((item) => item.id === 'GEN.WindingTemp1')!
    const occupancy = modbusOccupancy(
      winding.address!.modbus!,
      winding.dataType,
      catalog.devices.find((item) => item.id === winding.deviceId) as EditableDevice,
    )
    expect(occupancy.reservation).toBe(true)
    expect(occupancy.rangeText).toContain('跨度未确认')
  })
})

describe('Modbus 寄存器按位解析（bitOffset）', () => {
  function bitTag(id: string, bitOffset: number, over: Partial<EditableTag> = {}): EditableTag {
    return tag({
      id, dataType: 'bool',
      address: {
        modbus: {
          area: 'inputRegister', offset: 100, rawType: 'uint16', byteOrder: 'ABCD',
          scale: 1, bias: 0, bitOffset,
        },
      },
      ...over,
    })
  }

  it('合法占用固定为 1 个寄存器且显示位号', () => {
    const occupancy = modbusOccupancy(
      { area: 'inputRegister', offset: 32768, rawType: 'uint16', bitOffset: 3 },
      'bool',
      modbusDevice,
    )
    expect(occupancy).toMatchObject({
      start: 32768, end: 32768, width: 1, unit: '寄存器', reservation: false,
      isRegisterBit: true, bitOffset: 3, rawType: 'uint16',
    })
    expect(occupancy.rangeText).toBe('32768.bit3（寄存器第 3 位）')
    expect(occupancy.compactText).toBe('32768.bit3')

    for (const bitOffset of [0, 15]) {
      const edge = modbusOccupancy(
        { area: 'holdingRegister', offset: 1, rawType: 'int16', bitOffset },
        'bool',
        modbusDevice,
      )
      expect(edge).toMatchObject({ width: 1, isRegisterBit: true, bitOffset })
    }

    const outOfRange = modbusOccupancy(
      { area: 'inputRegister', offset: 10, rawType: 'uint16', bitOffset: 16 },
      'bool',
      modbusDevice,
    )
    expect(outOfRange.isRegisterBit).toBe(false)
    expect(outOfRange.bitOffset).toBeUndefined()
    expect(outOfRange.unsupported).toBe(false)
    expect(outOfRange.rangeText).toBe('10（1 个寄存器）')

    const coil = modbusOccupancy({ area: 'coil', offset: 5, bitOffset: 3 }, 'bool', modbusDevice)
    expect(coil.isRegisterBit).toBe(false)
    expect(coil.unit).toBe('位')
  })

  it('描述地址时附带 .bit 位号', () => {
    expect(describeModbusAddress({
      modbus: { area: 'inputRegister', offset: 32768, rawType: 'uint16', bitOffset: 3 },
    })).toContain('偏移 32768.bit3（0x8000）')
    expect(describeModbusAddress({
      modbus: { area: 'holdingRegister', offset: 100, bitOffset: 0 },
    })).toContain('偏移 100.bit0')
  })

  it('合法按位配置不报错且不再提示“寄存器不能用于 bool”', () => {
    for (const rawType of [undefined, 'int16', 'uint16'] as const) {
      const problems = modbusAddressProblems({
        address: {
          area: 'holdingRegister', offset: 100, rawType, byteOrder: 'ABCD',
          scale: 1, bias: 0, bitOffset: 3,
        },
        dataType: 'bool',
        device: modbusDevice,
      })
      expect(problems).toEqual([])
    }

    const input = modbusAddressProblems({
      address: { area: 'inputRegister', offset: 100, bitOffset: 15 },
      dataType: 'bool',
      device: modbusDevice,
    })
    expect(input).toEqual([])
  })

  it('位偏移范围、区域与类型约束报错', () => {
    for (const bitOffset of [-1, 16, 1.5, Number.NaN]) {
      const problems = modbusAddressProblems({
        address: { area: 'holdingRegister', offset: 1, bitOffset },
        dataType: 'bool',
        device: modbusDevice,
      })
      expect(problems).toContainEqual(expect.objectContaining({ field: 'bitOffset', severity: 'error' }))
    }

    for (const area of ['coil', 'discreteInput'] as const) {
      const problems = modbusAddressProblems({
        address: { area, offset: 1, bitOffset: 3 },
        dataType: 'bool',
        device: modbusDevice,
      })
      expect(problems).toContainEqual(expect.objectContaining({ field: 'bitOffset', severity: 'error' }))
    }

    const nonBool = modbusAddressProblems({
      address: { area: 'inputRegister', offset: 1, bitOffset: 3 },
      dataType: 'float32',
      device: modbusDevice,
    })
    expect(nonBool).toContainEqual(expect.objectContaining({ field: 'dataType', severity: 'error' }))

    for (const rawType of ['int32', 'uint32', 'float32'] as const) {
      const problems = modbusAddressProblems({
        address: { area: 'holdingRegister', offset: 1, rawType, bitOffset: 3 },
        dataType: 'bool',
        device: modbusDevice,
      })
      expect(problems).toContainEqual(expect.objectContaining({ field: 'rawType', severity: 'error' }))
    }

    const converted = modbusAddressProblems({
      address: { area: 'holdingRegister', offset: 1, bitOffset: 3, scale: 2, bias: 1 },
      dataType: 'bool',
      device: modbusDevice,
    })
    expect(converted).toContainEqual(expect.objectContaining({ field: 'scale', severity: 'error' }))
    expect(converted).toContainEqual(expect.objectContaining({ field: 'bias', severity: 'error' }))

    const writable = modbusAddressProblems({
      address: { area: 'holdingRegister', offset: 1, bitOffset: 3, writeFunc: 'fc06' },
      dataType: 'bool',
      device: modbusDevice,
    })
    expect(writable).toContainEqual(expect.objectContaining({ field: 'writeFunc', severity: 'error' }))
    expect(writable.find((item) => item.field === 'writeFunc')?.message).toContain('禁止')
  })

  it('未设置 bitOffset 的寄存器 bool 保持警告并提示按位解析或位区', () => {
    const problems = modbusAddressProblems({
      address: { area: 'holdingRegister', offset: 100, rawType: 'uint16', byteOrder: 'ABCD' },
      dataType: 'bool',
      device: modbusDevice,
    })
    expect(problems).toContainEqual(expect.objectContaining({ field: 'dataType', severity: 'warn' }))
    const message = problems.find((item) => item.field === 'dataType')?.message ?? ''
    expect(message).toContain('寄存器区不能直接把 bool')
    expect(message).toContain('bitOffset')
    expect(message).toContain('0–15')
    expect(message).toContain('线圈/离散输入')
  })

  it('同寄存器不同位合法共享，同一位重复报重叠并写出位号', () => {
    const shared = [bitTag('B0', 0), bitTag('B15', 15), bitTag('B7', 7)]
    expect(findModbusOverlaps(shared, [modbusDevice])).toEqual([])

    const duplicates = [bitTag('A', 3), bitTag('B', 3)]
    const overlaps = findModbusOverlaps(duplicates, [modbusDevice])
    expect(overlaps).toHaveLength(1)
    expect(overlaps[0]).toMatchObject({
      firstId: 'A', secondId: 'B', start: 100, end: 100, bitOffset: 3,
      firstRange: '100.bit3（寄存器第 3 位）', secondRange: '100.bit3（寄存器第 3 位）',
    })
    const message = describeModbusOverlap(overlaps[0], (id) => id === 'A' ? '源表第 2 行' : '现有信号')
    expect(message).toContain('地址重叠')
    expect(message).toContain('在 100.bit3 位重复')
    expect(message).toContain('源表第 2 行')
    expect(message).toContain('不能用于本批采集')
  })

  it('字独占项覆盖到的全部寄存器位点都报冲突，不同寄存器位互不干扰', () => {
    const word = tag({
      id: 'Word', dataType: 'uint16',
      address: { modbus: { area: 'inputRegister', offset: 100, rawType: 'uint16', byteOrder: 'ABCD' } },
    })
    const bits = [bitTag('B0', 0), bitTag('B1', 1), bitTag('B7', 7)]
    const overlaps = findModbusOverlaps([word, ...bits], [modbusDevice])
    expect(overlaps).toHaveLength(3)
    expect(overlaps.every((item) => item.firstId === 'Word' && item.bitOffset === undefined)).toBe(true)
    expect(overlaps.map((item) => item.secondId).sort()).toEqual(['B0', 'B1', 'B7'])
    for (const overlap of overlaps) {
      const message = describeModbusOverlap(overlap)
      expect(message).toContain('Word')
      expect(message).toContain('.bit')
      expect(message).toContain('交叠')
    }

    const wide = tag({
      id: 'Wide', dataType: 'float32',
      address: { modbus: { area: 'inputRegister', offset: 100, rawType: 'float32', byteOrder: 'ABCD' } },
    })
    const nextRegisterBit = bitTag('Next', 0, {
      address: {
        modbus: {
          area: 'inputRegister', offset: 101, rawType: 'uint16', byteOrder: 'ABCD',
          scale: 1, bias: 0, bitOffset: 0,
        },
      },
    })
    const wordOverlaps = findModbusOverlaps([wide, nextRegisterBit], [modbusDevice])
    expect(wordOverlaps).toHaveLength(1)
    expect(wordOverlaps[0]).toMatchObject({ firstId: 'Wide', secondId: 'Next', start: 101, end: 101 })

    const separateRegisters = [bitTag('R100', 0), bitTag('R101', 0, {
      address: {
        modbus: {
          area: 'inputRegister', offset: 101, rawType: 'uint16', byteOrder: 'ABCD',
          scale: 1, bias: 0, bitOffset: 0,
        },
      },
    })]
    expect(findModbusOverlaps(separateRegisters, [modbusDevice])).toEqual([])
  })

  it('字与位重复槽位同时存在时，同时报告字-位冲突与同位重复', () => {
    const word = tag({
      id: 'Word', dataType: 'uint16',
      address: { modbus: { area: 'inputRegister', offset: 100, rawType: 'uint16', byteOrder: 'ABCD' } },
    })
    const overlaps = findModbusOverlaps([word, bitTag('A', 3), bitTag('B', 3)], [modbusDevice])
    expect(overlaps).toHaveLength(3)
    expect(overlaps.filter((item) => item.bitOffset === 3)).toHaveLength(1)
    expect(overlaps.filter((item) => item.secondId !== 'Word' && item.firstId === 'Word')).toHaveLength(2)
  })
})
