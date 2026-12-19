import type { TagAccess, TagAddress, TagDataType } from '../contracts'
import type { EditableDevice, EditableTag, ModbusArea, ModbusRawType } from './tagDraft'
import { tagTypeLabel } from './tagType'

/**
 * Modbus 地址的共用判定：手工表单、表格导入、保存前校验和表格显示都走这里，
 * 保证“寄存器原始类型、占用跨度、重叠、越界”只有一套口径。
 *
 * 关键兼容规则（与后端读取规划一致）：
 * - 位区（线圈/离散输入）只接受 bool，占 1 位，不配置原始寄存器类型或非恒等换算。
 * - 寄存器区按“显式 rawType，否则画面类型”确定宽度：16 位占 1 个寄存器，32 位占 2 个。
 * - 旧工程里没有 rawType 的预留地址（非 Modbus 数据源）只把起点当作已确认位置，
 *   不凭画面类型猜两个字，避免 420–425 这类旧预留被误报重叠或被改写。
 */
export type ModbusAddressValue = NonNullable<TagAddress['modbus']>

export const MODBUS_RAW_TYPES: readonly ModbusRawType[] = [
  'int16', 'uint16', 'int32', 'uint32', 'float32',
]

export const MODBUS_AREA_NAMES: Record<ModbusArea, string> = {
  coil: '线圈',
  discreteInput: '离散输入',
  holdingRegister: '保持寄存器',
  inputRegister: '输入寄存器',
}

const BYTE_ORDERS = ['ABCD', 'BADC', 'CDAB', 'DCBA'] as const
const WRITE_FUNCS = ['fc05', 'fc06', 'fc16'] as const

export function isRegisterArea(area: ModbusArea): boolean {
  return area === 'holdingRegister' || area === 'inputRegister'
}

export function isBitArea(area: ModbusArea): boolean {
  return area === 'coil' || area === 'discreteInput'
}

export function isWritableModbusArea(area: ModbusArea): boolean {
  return area === 'coil' || area === 'holdingRegister'
}

export function isModbusDevice(device?: Pick<EditableDevice, 'protocol'> | null): boolean {
  return device?.protocol === 'modbus-tcp' || device?.protocol === 'modbus-rtu'
}

/** 01/02/03/04；未知区域返回 0。 */
export function modbusFunctionCode(area: ModbusArea): 1 | 2 | 3 | 4 | 0 {
  switch (area) {
    case 'coil': return 1
    case 'discreteInput': return 2
    case 'holdingRegister': return 3
    case 'inputRegister': return 4
    default: return 0
  }
}

/** 16 位类型占 1 个寄存器，32 位类型占 2 个；不支持的类型返回 0。 */
export function registerWidth(type: string | undefined | null): number {
  switch (type) {
    case 'int16':
    case 'uint16':
      return 1
    case 'int32':
    case 'uint32':
    case 'float32':
      return 2
    default:
      return 0
  }
}

/** 界面、模板和导出统一使用英文短名；内部仍保存 float32。 */
export function rawTypeLabel(rawType: ModbusRawType): string {
  return tagTypeLabel(rawType)
}

export function rawTypeHint(rawType: ModbusRawType): string {
  switch (rawType) {
    case 'int16': return 'TwinCAT INT，16 位有符号'
    case 'uint16': return 'TwinCAT UINT，16 位无符号'
    case 'int32': return 'TwinCAT DINT，32 位有符号'
    case 'uint32': return 'TwinCAT UDINT，32 位无符号'
    case 'float32': return 'TwinCAT REAL，32 位浮点'
  }
}

export interface ModbusOccupancy {
  area: ModbusArea
  start: number
  end: number
  /** 位区按位，寄存器区按寄存器；不支持的类型为 0。 */
  width: number
  unit: '位' | '寄存器'
  /** 没有显式 rawType 的非 Modbus 数据源预留地址：只确认起点，跨度未确认。 */
  reservation: boolean
  rawType?: ModbusRawType
  /** 寄存器按位解析时的位号（0..15）。 */
  bitOffset?: number
  /** 寄存器区按位解析的 bool 信号：合法共享同一寄存器的不同位。 */
  isRegisterBit: boolean
  /** 实际参与解码的类型：显式 rawType 或画面数据类型；位区固定 bool。 */
  effectiveType: string
  unsupported: boolean
  /** 例如“32768–32769（2 个寄存器）”或“420（起点，跨度未确认）”。 */
  rangeText: string
  /** 表格里的短形式，例如“32768–32769”。 */
  compactText: string
}

export function modbusOccupancy(
  address: Pick<ModbusAddressValue, 'area' | 'offset' | 'rawType' | 'bitOffset'>,
  dataType: TagDataType,
  device?: Pick<EditableDevice, 'protocol'> | null,
): ModbusOccupancy {
  const functionCode = modbusFunctionCode(address.area)
  const bitArea = functionCode === 1 || functionCode === 2
  const registerArea = functionCode === 3 || functionCode === 4
  const bitOffset = registerArea && typeof address.bitOffset === 'number'
    && Number.isInteger(address.bitOffset) && address.bitOffset >= 0 && address.bitOffset <= 15
    ? address.bitOffset
    : undefined
  const isRegisterBit = bitOffset !== undefined
  const rawType = bitArea ? undefined : address.rawType
  const reservation = !bitArea && !isRegisterBit && rawType === undefined && !isModbusDevice(device)
  const effectiveType = bitArea ? 'bool' : rawType ?? dataType
  const width = bitArea || isRegisterBit ? 1 : registerWidth(effectiveType)
  const unsupported = width === 0
  const start = address.offset
  const end = reservation ? start : start + Math.max(1, width) - 1
  const unit: ModbusOccupancy['unit'] = bitArea ? '位' : '寄存器'
  const rangeText = isRegisterBit
    ? `${start}.bit${bitOffset}（寄存器第 ${bitOffset} 位）`
    : reservation
      ? `起点 ${start}（跨度未确认）`
      : unsupported
        ? `起点 ${start}（类型不支持，跨度未确认）`
        : width === 1
          ? `${start}（1 个${unit}）`
          : `${start}–${end}（${width} 个${unit}）`
  const compactText = isRegisterBit
    ? `${start}.bit${bitOffset}`
    : reservation
      ? `起点 ${start}`
      : unsupported
        ? `起点 ${start}（未支持）`
        : width === 1
          ? `${start}`
          : `${start}–${end}`
  return {
    area: address.area, start, end, width, unit, reservation, rawType,
    effectiveType, unsupported, rangeText, compactText, isRegisterBit,
    ...(bitOffset !== undefined ? { bitOffset } : {}),
  }
}

export type ModbusProblemField =
  | 'area'
  | 'offset'
  | 'rawType'
  | 'byteOrder'
  | 'scale'
  | 'bias'
  | 'writeFunc'
  | 'bitOffset'
  | 'dataType'

export interface ModbusAddressProblem {
  field: ModbusProblemField
  severity: 'error' | 'warn'
  message: string
}

export interface ModbusProblemInput {
  address: Pick<
    ModbusAddressValue,
    'area' | 'offset' | 'rawType' | 'byteOrder' | 'scale' | 'bias' | 'writeFunc' | 'bitOffset'
  >
  dataType: TagDataType
  access?: TagAccess
  device?: Pick<EditableDevice, 'protocol'> | null
  /** 读取建议（未确认 rawType/字节序、寄存器里的 bool 等）只在新增或修改映射时提示。 */
  includeReadAdvice?: boolean
}

export function modbusAddressProblems(input: ModbusProblemInput): ModbusAddressProblem[] {
  const { address, dataType, access, device } = input
  const includeReadAdvice = input.includeReadAdvice ?? true
  const problems: ModbusAddressProblem[] = []
  const functionCode = modbusFunctionCode(address.area)
  const bitArea = functionCode === 1 || functionCode === 2
  const registerArea = functionCode === 3 || functionCode === 4
  const occupancy = modbusOccupancy(address, dataType, device)
  const error = (field: ModbusProblemField, message: string) =>
    problems.push({ field, severity: 'error', message })
  const warn = (field: ModbusProblemField, message: string) =>
    problems.push({ field, severity: 'warn', message })

  if (functionCode === 0) {
    error('area', `Modbus 区域「${String(address.area)}」无效；请选择线圈、离散输入、保持寄存器或输入寄存器。`)
  } else if (isModbusDevice(device) && (functionCode === 2 || functionCode === 4) && (access === 'rw' || access === 'wo')) {
    error('area', '离散输入和输入寄存器为 Modbus 只读区，读写或只写变量请改用线圈或保持寄存器，或将权限改为只读。')
  }

  if (!Number.isInteger(address.offset) || address.offset < 0 || address.offset > 0xffff) {
    error('offset', 'Modbus 偏移必须是从 0 起、0–65535 的整数。')
  } else if (!occupancy.unsupported && occupancy.end > 0xffff) {
    error(
      'offset',
      `变量占用 ${occupancy.start}–${occupancy.end}，超过末地址 65535；请改小偏移或缩短原始类型。`,
    )
  }

  if (address.scale !== undefined && address.scale !== null
    && (!Number.isFinite(address.scale) || address.scale === 0)) {
    error('scale', 'Modbus 比例必须是非零有限数；只做一次“原始值 × 比例 + 偏置”。')
  }
  if (address.bias !== undefined && address.bias !== null && !Number.isFinite(address.bias)) {
    error('bias', 'Modbus 偏置必须是有限数。')
  }
  if (address.byteOrder !== undefined
    && !BYTE_ORDERS.includes(address.byteOrder as (typeof BYTE_ORDERS)[number])) {
    error('byteOrder', `Modbus 字节序「${String(address.byteOrder)}」无效；可用 ABCD、BADC、CDAB、DCBA。`)
  }
  if (address.writeFunc !== undefined) {
    const valid = WRITE_FUNCS.includes(address.writeFunc as (typeof WRITE_FUNCS)[number])
    const matches = address.writeFunc === 'fc05'
      ? functionCode === 1
      : (address.writeFunc === 'fc06' || address.writeFunc === 'fc16') && functionCode === 3
    if (!valid || !matches) {
      error('writeFunc', '写功能码与 Modbus 区域不匹配：fc05 只用于线圈，fc06/fc16 只用于保持寄存器。')
    } else if (address.writeFunc === 'fc06' && registerWidth(address.rawType ?? dataType) > 1) {
      error('writeFunc', 'FC06 仅支持 16 位单寄存器写入，32 位数据类型请改用 FC16。')
    }
  }
  if (address.rawType !== undefined
    && (!registerArea || !MODBUS_RAW_TYPES.includes(address.rawType))) {
    error(
      'rawType',
      bitArea
        ? '数字量区（线圈/离散输入）只接受 bool，不能设置寄存器原始类型。请改为“随变量类型”，或把区域改回寄存器区。'
        : '寄存器原始类型无效；可用 int16、uint16、int32、uint32、float。',
    )
  }

  const bitOffset = address.bitOffset
  const hasBitOffset = bitOffset !== undefined
  const isRegisterBit = occupancy.isRegisterBit
  if (hasBitOffset) {
    if (typeof bitOffset !== 'number' || !Number.isInteger(bitOffset) || bitOffset < 0 || bitOffset > 15) {
      error('bitOffset', '寄存器位偏移必须是从 0 到 15 的整数（LSB=0）。')
    } else if (!registerArea) {
      error('bitOffset', '寄存器位偏移只能用于保持寄存器或输入寄存器；线圈和离散输入按位寻址，不需要位偏移。')
    }
  }
  if (hasBitOffset && registerArea) {
    if (dataType !== 'bool') {
      error(
        'dataType',
        `寄存器按位解析只接受 bool，当前画面类型是 ${tagTypeLabel(dataType)}。请把画面类型改为 bool，或移除位偏移。`,
      )
    }
    if (address.rawType === 'int32' || address.rawType === 'uint32' || address.rawType === 'float32') {
      error(
        'rawType',
        '寄存器按位解析只支持 16 位寄存器原始类型 int16 或 uint16；不能使用 32 位类型。',
      )
    }
    if (address.scale !== undefined && address.scale !== null
      && Number.isFinite(address.scale) && address.scale !== 0 && address.scale !== 1) {
      error('scale', '寄存器按位解析的比例必须为 1；需要缩放请使用整字读取。')
    }
    if (address.bias !== undefined && address.bias !== null
      && Number.isFinite(address.bias) && address.bias !== 0) {
      error('bias', '寄存器按位解析的偏置必须为 0；需要零点补偿请使用整字读取。')
    }
    if (address.writeFunc !== undefined) {
      error('writeFunc', '寄存器按位解析点位保持只读，禁止配置写功能码 writeFunc，避免共享寄存器读-改-写竞争。')
    }
  }

  if (bitArea) {
    if (dataType !== 'bool') {
      error(
        'dataType',
        `数字量区只接受 bool，当前画面类型是 ${tagTypeLabel(dataType)}。请改用寄存器区，或把画面类型改为 bool。`,
      )
    }
    if (address.scale !== undefined && address.scale !== null && address.scale !== 1) {
      error('scale', '数字量区按位读取，比例必须为 1；需要缩放请使用寄存器区。')
    }
    if (address.bias !== undefined && address.bias !== null && address.bias !== 0) {
      error('bias', '数字量区按位读取，偏置必须为 0；需要零点补偿请使用寄存器区。')
    }
  }

  if (registerArea && includeReadAdvice && !isRegisterBit) {
    if (occupancy.reservation) {
      warn('rawType', '预留地址只确定了起点，实际占用范围可能与相邻变量重叠。请核对数据源的寄存器原始类型。')
    } else if (occupancy.unsupported) {
      warn(
        'rawType',
        address.rawType === undefined
          ? `未明确寄存器原始类型，画面类型 ${tagTypeLabel(dataType)} 也不能确定寄存器宽度。实际采集前请按数据源映射表确认。`
          : `寄存器原始类型 ${String(address.rawType)} 与画面类型 ${tagTypeLabel(dataType)} 无法确定读取宽度。实际采集会跳过此点。`,
      )
    }
    if (dataType === 'string' || (dataType === 'bool' && !isRegisterBit)) {
      warn(
        'dataType',
        dataType === 'bool'
          ? '寄存器区不能直接把 bool 当作数值读取；实际采集会跳过此点。开关量请使用线圈/离散输入，或为 16 位寄存器设置位偏移 bitOffset（0–15），文本请改用受支持的编码约定。'
          : '寄存器区不能直接把 string 当作数值读取；实际采集会跳过此点。文本请改用受支持的编码约定。',
      )
    }
    if (!occupancy.reservation && occupancy.width === 2 && address.byteOrder === undefined) {
      warn(
        'byteOrder',
        '此值占两个寄存器，必须按数据源映射表明确字节顺序；留空不会被当作 ABCD，也不会自动启用采集。',
      )
    }
    const rawType = address.rawType
    const integerRaw = rawType === 'int16' || rawType === 'uint16' || rawType === 'int32' || rawType === 'uint32'
    const integerScreen = dataType === 'int16' || dataType === 'uint16' || dataType === 'int32' || dataType === 'uint32'
    const scale = address.scale ?? 1
    if (integerRaw && integerScreen && Number.isFinite(scale) && !Number.isInteger(scale)) {
      warn(
        'scale',
        `整数原始值 × 比例 ${scale} 可能得到小数，画面类型 ${dataType} 会拒绝；请确认是否应把画面类型改为 float。`,
      )
    }
  }

  return problems
}

export interface ModbusOverlap {
  deviceId: string
  area: ModbusArea
  firstId: string
  secondId: string
  firstRange: string
  secondRange: string
  firstStart: number
  firstEnd: number
  secondStart: number
  secondEnd: number
  /** 两者实际交叠的区间。 */
  start: number
  end: number
  /** 同一寄存器同一位重复占用时的位号（0..15）。 */
  bitOffset?: number
}

interface MappedTag {
  tag: EditableTag
  occupancy: ModbusOccupancy
}

function compareTagId(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function overlapOf(first: MappedTag, second: MappedTag, bitOffset?: number): ModbusOverlap {
  return {
    deviceId: first.tag.deviceId,
    area: first.occupancy.area,
    firstId: first.tag.id,
    secondId: second.tag.id,
    firstRange: first.occupancy.rangeText,
    secondRange: second.occupancy.rangeText,
    firstStart: first.occupancy.start,
    firstEnd: first.occupancy.end,
    secondStart: second.occupancy.start,
    secondEnd: second.occupancy.end,
    start: Math.max(first.occupancy.start, second.occupancy.start),
    end: Math.min(first.occupancy.end, second.occupancy.end),
    ...(bitOffset !== undefined ? { bitOffset } : {}),
  }
}

/**
 * 同数据源、同区域的占用区间重叠。不同数据源或不同区域即使偏移相同也不算冲突。
 *
 * 与后端扫描线算法一致（O(N log N)）：
 * - 同寄存器不同 bitOffset 的寄存器按位项合法共享，不报重叠；
 * - 同寄存器相同 bitOffset 报重叠，并在结果中携带位号；
 * - 字独占项（无 bitOffset）与任何覆盖到的寄存器位项均报重叠；
 * - 同偏移的字独占项排在寄存器位项之前，保证字-位冲突覆盖该字上的全部位点。
 */
export function findModbusOverlaps(
  tags: readonly EditableTag[],
  devices: readonly EditableDevice[],
): ModbusOverlap[] {
  const deviceMap = new Map(devices.map((device) => [device.id, device]))
  const groups = new Map<string, MappedTag[]>()
  for (const tag of tags) {
    const modbus = tag.address?.modbus
    if (!modbus) continue
    if (modbusFunctionCode(modbus.area) === 0) continue
    if (!Number.isInteger(modbus.offset) || modbus.offset < 0 || modbus.offset > 0xffff) continue
    const occupancy = modbusOccupancy(modbus, tag.dataType, deviceMap.get(tag.deviceId))
    // 宽度未知时 end 等于起点。该起点仍会和其他信号的已知范围冲突。
    if (occupancy.end > 0xffff) continue
    const key = `${tag.deviceId}\u0000${modbus.area}`
    const list = groups.get(key) ?? []
    list.push({ tag, occupancy })
    groups.set(key, list)
  }

  const overlaps: ModbusOverlap[] = []
  for (const list of groups.values()) {
    list.sort((left, right) => left.occupancy.start - right.occupancy.start
      || (left.occupancy.isRegisterBit ? 1 : 0) - (right.occupancy.isRegisterBit ? 1 : 0)
      || (left.occupancy.bitOffset ?? -1) - (right.occupancy.bitOffset ?? -1)
      || compareTagId(left.tag.id, right.tag.id))
    let furthestWord: MappedTag | null = null
    const seenBits = new Map<string, MappedTag>()
    for (const current of list) {
      if (current.occupancy.isRegisterBit) {
        const bitOffset = current.occupancy.bitOffset ?? -1
        if (furthestWord && furthestWord.occupancy.end >= current.occupancy.start) {
          overlaps.push(overlapOf(furthestWord, current))
        }
        const bitKey = `${current.occupancy.start}\u0000${bitOffset}`
        const previousBit = seenBits.get(bitKey)
        if (previousBit) {
          overlaps.push(overlapOf(previousBit, current, bitOffset))
        } else {
          seenBits.set(bitKey, current)
        }
        continue
      }
      if (furthestWord && furthestWord.occupancy.end >= current.occupancy.start) {
        overlaps.push(overlapOf(furthestWord, current))
      }
      if (!furthestWord || current.occupancy.end > furthestWord.occupancy.end) {
        furthestWord = current
      }
    }
  }
  return overlaps
}

/** 预览、详情和保存确认共用的中文重叠提示，必须写清双方编号、范围和来源。 */
export function describeModbusOverlap(
  overlap: ModbusOverlap,
  sourceOf?: (tagId: string) => string,
): string {
  const firstSource = sourceOf?.(overlap.firstId) ?? '现有变量'
  const secondSource = sourceOf?.(overlap.secondId) ?? '现有变量'
  const conflict = overlap.bitOffset !== undefined
    ? `在 ${overlap.start}.bit${overlap.bitOffset} 位重复`
    : `在 ${overlap.start}–${overlap.end} 交叠`
  return `地址重叠：数据源「${overlap.deviceId}」的 ${MODBUS_AREA_NAMES[overlap.area]} 区，`
    + `变量「${overlap.firstId}」占用 ${overlap.firstRange}，与「${overlap.secondId}」占用 ${overlap.secondRange} `
    + `${conflict}（${firstSource}；${secondSource}）。`
    + '重叠双方都不能用于本批采集，请核对数据源映射表；系统不会按顺序保留其中一项。'
}
