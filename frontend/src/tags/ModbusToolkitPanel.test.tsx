import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import type {
  DeviceDefinition,
  ModbusCodegenRequest,
  ModbusCodegenResponse,
  ModbusPlanRequest,
  ModbusPlanResponse,
  TagDefinition,
  TagsJson,
} from '../contracts'
import { HmiApiError } from '../services/apiClient'
import { createHookRenderer, findElement } from '../test/renderHooks'
import * as downloadModule from './download'
import { ModbusToolkitPanel } from './ModbusToolkitPanel'
import type { ModbusToolkitPanelProps } from './ModbusToolkitPanel'
import { TagDeviceView } from './TagDeviceView'
import type { TagDeviceViewProps } from './TagDeviceView'
import { TagSignalTable } from './TagSignalTable'
import { DEFAULT_TAG_SORT, EMPTY_TAG_FILTERS, paginate } from './tagFilters'
import type { EditableDevice, EditableTag } from './tagDraft'
import { editableDevices } from './tagFixtures'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const mbTcpDevice: DeviceDefinition = {
  id: 'mb-plc-1',
  protocol: 'modbus-tcp',
  enabled: true,
  pollIntervalMs: 500,
  modbus: {
    host: '192.168.1.30',
    port: 502,
    unitId: 1,
    heartbeat: { tagId: 'PLC.Heartbeat', timeoutMs: 3000 },
  },
}

const mbRtuDevice: DeviceDefinition = {
  id: 'mb-rtu-2',
  protocol: 'modbus-rtu',
  enabled: false,
  pollIntervalMs: 1000,
  modbus: { serialPort: 'COM2', baudRate: 9600, unitId: 2 },
}

const sampleCatalog: TagsJson = {
  schemaVersion: '1.0',
  devices: [mbTcpDevice, mbRtuDevice],
  tags: [
    {
      id: 'PLC.Heartbeat',
      name: 'PLC 心跳计数',
      group: 'SYS',
      dataType: 'uint16',
      access: 'ro',
      deviceId: 'mb-plc-1',
      address: { modbus: { area: 'inputRegister', offset: 32768, rawType: 'uint16', byteOrder: 'ABCD' } },
    },
    {
      id: 'PLC.Run',
      name: '运行反馈',
      group: 'MOTOR',
      dataType: 'bool',
      access: 'ro',
      deviceId: 'mb-plc-1',
    },
    {
      id: 'PLC.StartCmd',
      name: '启动指令',
      group: 'MOTOR',
      dataType: 'bool',
      access: 'rw',
      allowWrite: true,
      deviceId: 'mb-plc-1',
    },
    {
      id: 'PLC.Temp',
      name: '油温',
      group: 'MOTOR',
      dataType: 'float32',
      access: 'ro',
      deviceId: 'mb-plc-1',
    },
  ],
}

const samplePlanResponse: ModbusPlanResponse = {
  deviceId: 'mb-plc-1',
  preset: 'beckhoff-tf6250',
  baseOffset: 32768,
  mode: 'compact',
  boolMode: 'packBits',
  scope: 'unmappedOnly',
  assignedCount: 3,
  preservedCount: 1,
  skippedCount: 0,
  blockCountEstimate: 2,
  items: [
    {
      tagId: 'PLC.Heartbeat',
      name: 'PLC 心跳计数',
      group: 'SYS',
      dataType: 'uint16',
      access: 'ro',
      allowWrite: false,
      status: 'preserved',
      action: 'preserved',
      address: { area: 'inputRegister', offset: 32768, rawType: 'uint16', byteOrder: 'ABCD' },
      previousAddress: { area: 'inputRegister', offset: 32768, rawType: 'uint16', byteOrder: 'ABCD' },
      width: 1,
      area: 'inputRegister',
      offset: 32768,
      byteOrder: 'ABCD',
    },
    {
      tagId: 'PLC.Run',
      name: '运行反馈',
      group: 'MOTOR',
      dataType: 'bool',
      access: 'ro',
      allowWrite: false,
      status: 'assigned',
      action: 'assigned',
      address: { area: 'inputRegister', offset: 32769, rawType: 'uint16', byteOrder: 'ABCD', bitOffset: 0 },
      previousAddress: null,
      width: 1,
      area: 'inputRegister',
      offset: 32769,
      bitOffset: 0,
      byteOrder: 'ABCD',
    },
    {
      tagId: 'PLC.StartCmd',
      name: '启动指令',
      group: 'MOTOR',
      dataType: 'bool',
      access: 'rw',
      allowWrite: true,
      status: 'assigned',
      action: 'assigned',
      address: { area: 'coil', offset: 32768, byteOrder: 'ABCD', writeFunc: 'fc05' },
      previousAddress: null,
      width: 1,
      area: 'coil',
      offset: 32768,
      writeFunc: 'fc05',
      byteOrder: 'ABCD',
    },
    {
      tagId: 'PLC.Temp',
      name: '油温',
      group: 'MOTOR',
      dataType: 'float32',
      access: 'ro',
      allowWrite: false,
      status: 'assigned',
      action: 'assigned',
      address: { area: 'inputRegister', offset: 32770, rawType: 'float32', byteOrder: 'CDAB' },
      previousAddress: null,
      width: 2,
      area: 'inputRegister',
      offset: 32770,
      byteOrder: 'CDAB',
    },
  ],
  warnings: ['提示：已按 TF6250 建议字节序分配。'],
  errors: [],
  tags: [
    sampleCatalog.tags[0],
    {
      ...sampleCatalog.tags[1],
      address: { modbus: { area: 'inputRegister', offset: 32769, rawType: 'uint16', byteOrder: 'ABCD', bitOffset: 0 } },
    },
    {
      ...sampleCatalog.tags[2],
      address: { modbus: { area: 'coil', offset: 32768, byteOrder: 'ABCD', writeFunc: 'fc05' } },
    },
    {
      ...sampleCatalog.tags[3],
      address: { modbus: { area: 'inputRegister', offset: 32770, rawType: 'float32', byteOrder: 'CDAB' } },
    },
  ] as TagDefinition[],
}

const sampleCodegenResponse: ModbusCodegenResponse = {
  deviceId: 'mb-plc-1',
  baseOffset: 32768,
  gvlName: 'GVL',
  pouName: 'PRG_ModbusMap',
  gvlFileName: 'GVL.TcGVL',
  pouFileName: 'PRG_ModbusMap.TcPOU',
  gvlXml: '<?xml version="1.0"?><TcPlcObject Version="1.1.0.1"><GVL Name="GVL"/></TcPlcObject>',
  gvlDeclaration: "{attribute 'qualified_only'}\nVAR_GLOBAL\n    mb_Input_Registers : ARRAY [0..3] OF WORD;\nEND_VAR\n",
  pouXml: '<?xml version="1.0"?><TcPlcObject Version="1.1.0.1"><POU Name="PRG_ModbusMap"/></TcPlcObject>',
  stProgram: '// 心跳看门狗\nPLC.Heartbeat := PLC.Heartbeat + 1;\nGVL.mb_Input_Registers[1] := wTmpBitWord;\n',
  heartbeat: {
    tagId: 'PLC.Heartbeat',
    timeoutMs: 3000,
    plcSymbol: 'PLC.Heartbeat',
    included: true,
    statement: 'PLC.Heartbeat := PLC.Heartbeat + 1;',
    comment: '// 心跳看门狗：PLC.Heartbeat（超时 3000 ms）',
  },
  arrayBounds: {
    inputRegisters: {
      arrayName: 'mb_Input_Registers',
      start: 0,
      end: 3,
      count: 4,
      declaration: 'mb_Input_Registers : ARRAY [0..3] OF WORD;',
      maxIndex: 3,
    },
    outputCoils: {
      arrayName: 'mb_Output_Coils',
      start: 0,
      end: 0,
      count: 1,
      declaration: 'mb_Output_Coils : ARRAY [0..0] OF BOOL;',
      maxIndex: 0,
    },
  },
  entries: [
    {
      tagId: 'PLC.Run',
      name: '运行反馈',
      plcSymbol: 'PLC.Run',
      arrayName: 'mb_Input_Registers',
      array: 'mb_Input_Registers',
      area: 'inputRegister',
      functionCode: 4,
      readFunctionCode: 4,
      writeFunctionCode: null,
      offset: 32769,
      index: 1,
      width: 1,
      bitOffset: 0,
      byteOrder: 'ABCD',
      rawType: 'uint16',
      dataType: 'bool',
      plcType: 'BOOL',
      scale: 1,
      bias: 0,
      direction: 'PLC -> Modbus',
      directionKind: 'plcToModbus',
      isRegisterBit: true,
      formula: null,
    },
    {
      tagId: 'PLC.Temp',
      name: '油温',
      plcSymbol: 'PLC.Temp',
      arrayName: 'mb_Input_Registers',
      array: 'mb_Input_Registers',
      area: 'inputRegister',
      functionCode: 4,
      readFunctionCode: 4,
      writeFunctionCode: null,
      offset: 32770,
      index: 2,
      width: 2,
      bitOffset: null,
      byteOrder: 'CDAB',
      rawType: 'float32',
      dataType: 'float32',
      plcType: 'REAL',
      scale: 0.1,
      bias: 0,
      direction: 'PLC -> Modbus',
      directionKind: 'plcToModbus',
      isRegisterBit: false,
      formula: 'raw = (eng - 0.0) / 0.1',
    },
  ],
  skipped: [{ tagId: 'PLC.Text', name: '备注', reason: 'Modbus 代码生成不支持 string 类型。' }],
  warnings: ['信号「PLC.Text」已跳过：Modbus 代码生成不支持 string 类型。'],
}

function buttonText(element: ReactElement): string {
  return [element.props.children].flat(Infinity).filter((part) => typeof part === 'string').join('').trim()
}

function findButton(tree: ReactElement, label: string) {
  return findElement<{ disabled?: boolean; onClick: () => void }>(
    tree,
    (element) => element.type === 'button' && buttonText(element).includes(label),
  )!.props
}

function findControl(tree: ReactElement, ariaLabel: string) {
  return findElement<{
    value?: string
    checked?: boolean
    disabled?: boolean
    onChange: (event: unknown) => void
  }>(
    tree,
    (element) => (element.type === 'input' || element.type === 'select') && element.props['aria-label'] === ariaLabel,
  )!.props
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('ModbusToolkitPanel', () => {
  it('supports TF6250 and generic-zero presets, grouped gap, hex offset, preview and draft-only apply', async () => {
    const renderer = createHookRenderer()
    const planModbus = vi.fn<(body: ModbusPlanRequest, signal: AbortSignal) => Promise<ModbusPlanResponse>>(
      async () => samplePlanResponse,
    )
    const onApplyPlan = vi.fn()
    const props: ModbusToolkitPanelProps = {
      catalog: sampleCatalog,
      planModbus,
      generateModbusCode: vi.fn(),
      onApplyPlan,
      onClose: vi.fn(),
    }
    const draw = () => renderer.render(() => ModbusToolkitPanel(props))
    try {
      const initial = draw()
      expect(findControl(initial, '规划预设模板').value).toBe('beckhoff-tf6250')
      expect(findControl(initial, '规划偏移基址').value).toBe('32768')
      expect(findControl(initial, '16 位寄存器字节序').value).toBe('ABCD')
      expect(findControl(initial, '32 位寄存器字节序').value).toBe('CDAB')
      expect(findButton(initial, '应用规划到草稿').disabled).toBe(true)

      // 切换预设联动更新基址与 32 位字节序，并允许手工修改为 0x8000 与分组留白
      findControl(draw(), '规划预设模板').onChange({ target: { value: 'generic-zero' } })
      expect(findControl(draw(), '规划偏移基址').value).toBe('0')
      expect(findControl(draw(), '32 位寄存器字节序').value).toBe('ABCD')

      findControl(draw(), '规划预设模板').onChange({ target: { value: 'beckhoff-tf6250' } })
      expect(findControl(draw(), '规划偏移基址').value).toBe('32768')
      expect(findControl(draw(), '32 位寄存器字节序').value).toBe('CDAB')

      findControl(draw(), '规划偏移基址').onChange({ target: { value: '0x8000' } })
      findControl(draw(), '地址打包模式').onChange({ target: { value: 'grouped' } })
      findControl(draw(), '分组留白间隔').onChange({ target: { value: '16' } })
      findControl(draw(), '地址规划范围').onChange({ target: { value: 'repackAll' } })

      findButton(draw(), '生成规划预览').onClick()
      await settle()

      expect(planModbus).toHaveBeenCalledTimes(1)
      expect(planModbus.mock.calls[0][0]).toMatchObject({
        deviceId: 'mb-plc-1',
        preset: 'beckhoff-tf6250',
        baseOffset: 32768,
        mode: 'grouped',
        groupGap: 16,
        boolMode: 'packBits',
        scope: 'repackAll',
        wordByteOrder16: 'ABCD',
        wordByteOrder32: 'CDAB',
      })
      expect(planModbus.mock.calls[0][1]).toBeInstanceOf(AbortSignal)

      const previewHtml = renderToStaticMarkup(draw())
      expect(previewHtml).toContain('新分配')
      expect(previewHtml).toContain('预计合并读块数')
      expect(previewHtml).toContain('32769.0（0x8001）')
      expect(previewHtml).toContain('32770–32771（0x8002）')
      expect(previewHtml).toContain('FC05')
      expect(previewHtml).toContain('CDAB')

      const applyBtn = findButton(draw(), '应用规划到草稿')
      expect(applyBtn.disabled).toBe(false)
      applyBtn.onClick()
      expect(onApplyPlan).toHaveBeenCalledTimes(1)
      expect(onApplyPlan).toHaveBeenCalledWith(
        {
          deviceId: 'mb-plc-1',
          assignedCount: 3,
          assigned: [
            {
              tagId: 'PLC.Run',
              address: { area: 'inputRegister', offset: 32769, rawType: 'uint16', byteOrder: 'ABCD', bitOffset: 0 },
            },
            {
              tagId: 'PLC.StartCmd',
              address: { area: 'coil', offset: 32768, byteOrder: 'ABCD', writeFunc: 'fc05' },
            },
            {
              tagId: 'PLC.Temp',
              address: { area: 'inputRegister', offset: 32770, rawType: 'float32', byteOrder: 'CDAB' },
            },
          ],
        },
        expect.stringContaining('新分配 3 条'),
      )
      expect(onApplyPlan.mock.calls[0][0]).not.toHaveProperty('tags')
      expect(renderToStaticMarkup(draw())).toContain('尚未自动保存')
      // 应用后清除旧预览，避免误点重复应用
      expect(findButton(draw(), '应用规划到草稿').disabled).toBe(true)
    } finally {
      renderer.unmount()
    }
  })

  it('applies only assigned items for the target device without round-tripping untouched tags', async () => {
    const renderer = createHookRenderer()
    const catalog: TagsJson = {
      schemaVersion: '1.0',
      devices: [
        mbTcpDevice,
        { id: 'sim-1', protocol: 'simulator', enabled: true, pollIntervalMs: 500 },
      ],
      tags: [
        {
          id: 'SIM.Keep', name: '仿真保留', dataType: 'uint16', access: 'ro', deviceId: 'sim-1',
          alarm: { enabled: false, hh: null, h: null, l: null, ll: null },
        },
        {
          id: 'MB.Reserved32', name: '保留32位', dataType: 'uint32', access: 'ro', deviceId: 'mb-plc-1',
          address: { modbus: { area: 'inputRegister', offset: 400, rawType: 'uint32' } },
        },
        {
          id: 'MB.Assigned', name: '已分配', dataType: 'float32', access: 'ro', deviceId: 'mb-plc-1',
          address: { s7: { spec: 'DB1.DBD0' } },
          alarm: { enabled: true, hh: 90, h: 80, l: null, ll: null },
        },
      ],
    }
    const response: ModbusPlanResponse = {
      deviceId: 'mb-plc-1',
      preset: 'beckhoff-tf6250',
      baseOffset: 32768,
      mode: 'compact',
      boolMode: 'packBits',
      scope: 'unmappedOnly',
      assignedCount: 1,
      preservedCount: 1,
      skippedCount: 1,
      blockCountEstimate: 1,
      items: [
        {
          tagId: 'MB.Reserved32', dataType: 'uint32', access: 'ro', allowWrite: false,
          status: 'preserved', action: 'preserved',
          address: { area: 'inputRegister', offset: 400, rawType: 'uint32' },
          previousAddress: { area: 'inputRegister', offset: 400, rawType: 'uint32' },
        },
        {
          tagId: 'MB.Assigned', dataType: 'float32', access: 'ro', allowWrite: false,
          status: 'assigned', action: 'assigned',
          address: { area: 'inputRegister', offset: 32768, rawType: 'float32', byteOrder: 'CDAB' },
          previousAddress: null,
        },
        {
          tagId: 'MB.Skipped', dataType: 'bool', access: 'ro', allowWrite: false,
          status: 'skipped', action: 'skipped',
          address: { area: 'coil', offset: 1 },
        },
        {
          tagId: 'MB.AssignedNoAddress', dataType: 'bool', access: 'ro', allowWrite: false,
          status: 'assigned', action: 'assigned',
          address: null,
        },
      ],
      warnings: [],
      errors: [],
      // 模拟后端往返：非目标设备与保留点位被投影/剥离，不可用整表覆盖草稿。
      tags: [{
        ...catalog.tags[2],
        address: { modbus: { area: 'inputRegister', offset: 32768, rawType: 'float32', byteOrder: 'CDAB' } },
      }] as TagDefinition[],
    }
    const onApplyPlan = vi.fn()
    const props: ModbusToolkitPanelProps = {
      catalog,
      initialDeviceId: 'mb-plc-1',
      planModbus: vi.fn(async () => response),
      onApplyPlan,
      onClose: vi.fn(),
    }
    const draw = () => renderer.render(() => ModbusToolkitPanel(props))
    try {
      findButton(draw(), '生成规划预览').onClick()
      await settle()
      findButton(draw(), '应用规划到草稿').onClick()
      expect(onApplyPlan).toHaveBeenCalledTimes(1)
      expect(onApplyPlan).toHaveBeenCalledWith(
        {
          deviceId: 'mb-plc-1',
          assignedCount: 1,
          assigned: [{
            tagId: 'MB.Assigned',
            address: { area: 'inputRegister', offset: 32768, rawType: 'float32', byteOrder: 'CDAB' },
          }],
        },
        expect.stringContaining('新分配 1 条'),
      )
      expect(onApplyPlan.mock.calls[0][0]).not.toHaveProperty('tags')
    } finally {
      renderer.unmount()
    }
  })

  it('disables applying when plan has errors or assignedCount is 0', async () => {
    const renderer = createHookRenderer()
    const planModbus = vi.fn<(body: ModbusPlanRequest, signal: AbortSignal) => Promise<ModbusPlanResponse>>()
      .mockResolvedValueOnce({
        ...samplePlanResponse,
        assignedCount: 1,
        errors: ['地址空间不足：超出 65535。'],
      })
      .mockResolvedValueOnce({
        ...samplePlanResponse,
        assignedCount: 0,
        errors: [],
      })
    const props: ModbusToolkitPanelProps = {
      catalog: sampleCatalog,
      planModbus,
      onApplyPlan: vi.fn(),
      onClose: vi.fn(),
    }
    const draw = () => renderer.render(() => ModbusToolkitPanel(props))
    try {
      findButton(draw(), '生成规划预览').onClick()
      await settle()
      expect(renderToStaticMarkup(draw())).toContain('地址空间不足：超出 65535')
      expect(findButton(draw(), '应用规划到草稿').disabled).toBe(true)

      findButton(draw(), '生成规划预览').onClick()
      await settle()
      expect(findButton(draw(), '应用规划到草稿').disabled).toBe(true)
    } finally {
      renderer.unmount()
    }
  })

  it('generates TwinCAT GVL/ST code, renders entries/bounds/heartbeat, copies and downloads via downloadBlob', async () => {
    const renderer = createHookRenderer()
    const generateModbusCode = vi.fn<(body: ModbusCodegenRequest, signal: AbortSignal) => Promise<ModbusCodegenResponse>>(
      async () => sampleCodegenResponse,
    )
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const downloadSpy = vi.spyOn(downloadModule, 'downloadBlob').mockImplementation(() => {})

    const props: ModbusToolkitPanelProps = {
      catalog: sampleCatalog,
      initialTab: 'codegen',
      planModbus: vi.fn(),
      generateModbusCode,
      onApplyPlan: vi.fn(),
      onClose: vi.fn(),
    }
    const draw = () => renderer.render(() => ModbusToolkitPanel(props))
    try {
      const initialHtml = renderToStaticMarkup(draw())
      expect(initialHtml).toContain('TF6250 官方默认映射表名为 GVL')
      expect(initialHtml).toContain('将复用数据源已配置的心跳变量「PLC.Heartbeat」（超时 3000 ms）')

      findControl(draw(), '代码生成起始基址').onChange({ target: { value: '0x8000' } })
      findButton(draw(), '生成映射代码').onClick()
      await settle()

      expect(generateModbusCode).toHaveBeenCalledWith(
        {
          catalog: sampleCatalog,
          deviceId: 'mb-plc-1',
          baseOffset: 32768,
          gvlName: 'GVL',
          pouName: 'PRG_ModbusMap',
          sourcePrefix: 'GVL_Process',
          includeHeartbeat: true,
        },
        expect.any(AbortSignal),
      )

      const entriesHtml = renderToStaticMarkup(draw())
      expect(entriesHtml).toContain('心跳看门狗复用')
      expect(entriesHtml).toContain('PLC.Heartbeat := PLC.Heartbeat + 1;')
      expect(entriesHtml).toContain('mb_Input_Registers : ARRAY [0..3] OF WORD;')
      expect(entriesHtml).toContain('GVL.mb_Input_Registers[1]')
      expect(entriesHtml).toContain('bit 0')
      expect(entriesHtml).toContain('raw = (eng - 0.0) / 0.1')
      expect(entriesHtml).toContain('PLC.Text')

      // 切换至 GVL 声明子视图并复制/下载
      findButton(draw(), 'GVL 声明（.TcGVL）').onClick()
      const gvlHtml = renderToStaticMarkup(draw())
      expect(gvlHtml).toContain('mb_Input_Registers : ARRAY [0..3] OF WORD;')
      findButton(draw(), '复制声明').onClick()
      await settle()
      expect(writeText).toHaveBeenCalledWith(sampleCodegenResponse.gvlDeclaration)
      findButton(draw(), '下载 GVL.TcGVL').onClick()
      expect(downloadSpy).toHaveBeenCalledWith('GVL.TcGVL', expect.any(Blob))

      // 切换至 ST 映射程序子视图并复制/下载
      findButton(draw(), 'ST 映射程序（.TcPOU）').onClick()
      expect(renderToStaticMarkup(draw())).toContain('GVL.mb_Input_Registers[1] := wTmpBitWord;')
      findButton(draw(), '复制 ST 代码').onClick()
      await settle()
      expect(writeText).toHaveBeenCalledWith(sampleCodegenResponse.stProgram)
      findButton(draw(), '下载 PRG_ModbusMap.TcPOU').onClick()
      expect(downloadSpy).toHaveBeenCalledWith('PRG_ModbusMap.TcPOU', expect.any(Blob))
    } finally {
      renderer.unmount()
    }
  })

  it('aborts stale requests on device/parameter change and unmount, and displays API errors', async () => {
    const renderer = createHookRenderer()
    const pendingSignals: AbortSignal[] = []
    let resolveFirst!: (value: ModbusPlanResponse) => void
    const planModbus = vi.fn<(body: ModbusPlanRequest, signal: AbortSignal) => Promise<ModbusPlanResponse>>()
      .mockImplementationOnce((_body, signal) => {
        pendingSignals.push(signal)
        return new Promise((resolve) => { resolveFirst = resolve })
      })
      .mockRejectedValueOnce(new HmiApiError(400, { code: 'INVALID_MODBUS_PLAN_REQUEST', message: '起始偏移超出范围。' }))
      .mockImplementationOnce((_body, signal) => {
        pendingSignals.push(signal)
        return new Promise(() => {})
      })

    const props: ModbusToolkitPanelProps = {
      catalog: sampleCatalog,
      planModbus,
      onApplyPlan: vi.fn(),
      onClose: vi.fn(),
    }
    const draw = () => renderer.render(() => ModbusToolkitPanel(props))
    try {
      findButton(draw(), '生成规划预览').onClick()
      expect(pendingSignals).toHaveLength(1)
      expect(pendingSignals[0].aborted).toBe(false)

      // 切换设备中止旧请求，迟到的响应不能渲染
      findControl(draw(), '规划目标数据源').onChange({ target: { value: 'mb-rtu-2' } })
      expect(pendingSignals[0].aborted).toBe(true)
      resolveFirst(samplePlanResponse)
      await settle()
      expect(renderToStaticMarkup(draw())).not.toContain('地址规划变更预览')

      // 接口报错以中文展示
      findButton(draw(), '生成规划预览').onClick()
      await settle()
      expect(renderToStaticMarkup(draw())).toContain('起始偏移超出范围。')

      // 卸载中止在途请求
      findButton(draw(), '生成规划预览').onClick()
      expect(pendingSignals).toHaveLength(2)
      expect(pendingSignals[1].aborted).toBe(false)
      renderer.unmount()
      expect(pendingSignals[1].aborted).toBe(true)
    } finally {
      renderer.unmount()
    }
  })
})

describe('Phase 10 signal table bit display & device TF6250 shortcuts', () => {
  it('renders register-bit address, range caption and conflict badge in TagSignalTable', () => {
    const bitTag: EditableTag = {
      id: 'MB.AlarmBit3',
      name: '超温故障位',
      group: 'ALM',
      dataType: 'bool',
      access: 'ro',
      deviceId: 'meter-mb-1',
      address: {
        modbus: { area: 'inputRegister', offset: 32768, rawType: 'uint16', byteOrder: 'ABCD', bitOffset: 3 },
      },
    }
    const collidingBitTag: EditableTag = {
      ...bitTag,
      id: 'MB.AlarmBit3Dup',
      name: '同位冲突点',
    }
    const html = renderToStaticMarkup(
      <TagSignalTable
        tags={[bitTag]}
        page={paginate([bitTag], 1, 50)}
        pageSize={50}
        filters={EMPTY_TAG_FILTERS}
        sort={DEFAULT_TAG_SORT}
        devices={editableDevices()}
        values={{}}
        selectedId={null}
        changedIds={new Set()}
        draftCount={1}
        busy={false}
        onSelect={() => {}}
        onSort={() => {}}
        onFilters={() => {}}
        onPage={() => {}}
        onPageSize={() => {}}
        onAdd={() => {}}
        onCopy={() => {}}
        onDelete={() => {}}
      />,
    )
    expect(html).toContain('输入寄存器（只读字）<br/>偏移 32768.3（0x8000）')
    expect(html).toContain('寄存器按位 · bit 3')
    expect(html).not.toContain('地址冲突')

    const conflictHtml = renderToStaticMarkup(
      <TagSignalTable
        tags={[bitTag, collidingBitTag]}
        page={paginate([bitTag, collidingBitTag], 1, 50)}
        pageSize={50}
        filters={EMPTY_TAG_FILTERS}
        sort={DEFAULT_TAG_SORT}
        devices={editableDevices()}
        values={{}}
        selectedId={null}
        changedIds={new Set()}
        draftCount={2}
        busy={false}
        onSelect={() => {}}
        onSort={() => {}}
        onFilters={() => {}}
        onPage={() => {}}
        onPageSize={() => {}}
        onAdd={() => {}}
        onCopy={() => {}}
        onDelete={() => {}}
      />,
    )
    expect(conflictHtml).toContain('地址冲突')
    expect(conflictHtml).toContain('data-conflict="true"')
  })

  it('collapses Beckhoff TF6250 config by default on Modbus TCP, exposes offset/byte-order options when expanded, applies preset and opens toolkit', () => {
    const device: EditableDevice = {
      id: 'meter-mb-1',
      protocol: 'modbus-tcp',
      enabled: true,
      pollIntervalMs: 1000,
      modbus: {
        host: '10.20.30.40',
        port: 1502,
        unitId: 7,
        heartbeat: { tagId: 'MB.Pulse', timeoutMs: 3000 },
      },
    }
    const hbTag: EditableTag = {
      id: 'MB.Pulse',
      name: '心跳',
      dataType: 'uint16',
      access: 'ro',
      deviceId: 'meter-mb-1',
    }
    const onOpenModbusToolkit = vi.fn()
    const props: TagDeviceViewProps = {
      devices: [device],
      tags: [hbTag],
      selectedId: 'meter-mb-1',
      mode: 'existing',
      unsavedDeviceIds: [],
      statusSource: {
        signal: new AbortController().signal,
        etag: '"v1"',
        observedEtag: 'v1',
        mode: 'simulator',
        paused: true,
        read: async () => ({ mode: 'simulator', tagsEtag: 'v1', devices: [] }),
      },
      busy: false,
      onSelect: () => {},
      onAdd: () => {},
      onCreate: () => {},
      onApply: vi.fn(),
      onDelete: () => {},
      onBack: () => {},
      onCancelCreate: () => {},
      onOpenModbusToolkit,
    }
    const page = createHookRenderer()
    const editor = createHookRenderer()
    const formNode = () => findElement<{ device: EditableDevice; onCreate: () => void }>(
      page.render(() => TagDeviceView(props)),
      (el) => typeof el.type === 'function' && typeof el.props.onCreate === 'function' && !!el.props.device,
    )!
    const form = () => {
      const node = formNode()
      return editor.render(() => (node.type as (p: unknown) => ReactElement)(node.props))
    }
    try {
      const initial = form()
      const initialHtml = renderToStaticMarkup(initial)
      // 默认折叠，不展示冗余文案，也不直接展开详细参数
      expect(initialHtml).toContain('倍福 TF6250 辅助配置（可选）')
      expect(initialHtml).not.toContain('套用倍福 TF6250 建议参数')
      expect(initialHtml).not.toContain('切换协议会清空旧通信参数')
      expect(initialHtml).not.toContain('心跳超时未变化时，上位机会将本数据源的读数标为无效')

      // 勾选展开后显示偏移基址、16/32 位字节序、单一套用按钮与单一工具跳转按钮
      const toggle = findElement<{ checked: boolean; onChange: (event: unknown) => void }>(
        initial,
        (el) => el.type === 'input' && el.props['aria-label'] === '使用倍福 TF6250 辅助配置',
      )!.props
      toggle.onChange({ target: { checked: true } })

      const expanded = form()
      const expandedHtml = renderToStaticMarkup(expanded)
      expect(expandedHtml).toContain('默认偏移基址')
      expect(expandedHtml).toContain('0x8000')
      expect(expandedHtml).toContain('ABCD')
      expect(expandedHtml).toContain('CDAB')
      expect(expandedHtml).toContain('打开地址规划与 GVL/ST 代码工具 →')
      expect(expandedHtml).not.toContain('自动规划地址')
      expect(expandedHtml).not.toContain('生成倍福 GVL/ST 代码')

      // 修改 TF6250 偏移基址与字节序后点跳转，透传参数至工具面板
      findControl(expanded, 'TF6250 偏移基址').onChange({ target: { value: '0x8100' } })
      findControl(form(), 'TF6250 32 位字节序').onChange({ target: { value: 'ABCD' } })
      findButton(form(), '打开地址规划与 GVL/ST 代码工具 →').onClick()
      expect(onOpenModbusToolkit).toHaveBeenCalledTimes(1)
      expect(onOpenModbusToolkit).toHaveBeenCalledWith('meter-mb-1', 'plan', {
        baseOffset: '0x8100',
        wordByteOrder16: 'ABCD',
        wordByteOrder32: 'ABCD',
      })

      // 清空心跳超时后套用 TF6250 建议参数：重置偏移基址 32768 与 CDAB，补齐 3000 ms，端口改 502、站号改 1、读取间隔改 500，不改主机 IP 与心跳点
      findControl(form(), '心跳超时（毫秒）').onChange({ target: { value: '' } })
      findButton(form(), '套用倍福 TF6250 建议参数').onClick()
      const updated = form()
      expect(findControl(updated, '主机地址').value).toBe('10.20.30.40')
      expect(findControl(updated, '端口').value).toBe('502')
      expect(findControl(updated, '站号').value).toBe('1')
      expect(findControl(updated, '读取间隔').value).toBe('500')
      expect(findControl(updated, 'PLC 心跳变量').value).toBe('MB.Pulse')
      expect(findControl(updated, '心跳超时（毫秒）').value).toBe('3000')
      expect(findControl(updated, 'TF6250 偏移基址').value).toBe('32768')
      expect(findControl(updated, 'TF6250 32 位字节序').value).toBe('CDAB')
      // 表单有未应用修改时禁用跨视图跳转，防止丢失表单改动
      expect(findButton(updated, '打开地址规划与 GVL/ST 代码工具 →').disabled).toBe(true)

      // 切换为 Modbus RTU 时隐藏倍福 TF6250 辅助配置
      findControl(updated, '数据源协议').onChange({ target: { value: 'modbus-rtu' } })
      expect(renderToStaticMarkup(form())).not.toContain('倍福 TF6250 辅助配置（可选）')
    } finally {
      editor.unmount()
      page.unmount()
    }
  })
})
