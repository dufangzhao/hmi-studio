import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  DeviceDefinition,
  ModbusCodegenArrayBound,
  ModbusCodegenEntry,
  ModbusCodegenRequest,
  ModbusCodegenResponse,
  ModbusPlanBoolMode,
  ModbusPlanItem,
  ModbusPlanMode,
  ModbusPlanPreset,
  ModbusPlanRequest,
  ModbusPlanResponse,
  ModbusPlanScope,
  TagAddress,
  TagsJson,
} from '../contracts'
import { IconCopy, IconDownload, IconWarning } from '../app/icons'
import { HmiApiError } from '../services/apiClient'
import { downloadBlob } from './download'
import { isModbusDevice, MODBUS_AREA_NAMES } from './modbusMapping'
import { formatModbusOffset, MODBUS_BYTE_ORDERS, parseInteger, parseModbusOffset } from './tagAddress'
import type { ModbusByteOrder } from './tagDraft'
import { accessLabel, protocolLabel } from './tagDraft'
import { tagTypeLabel } from './tagType'
import './modbusToolkit.css'

export type ModbusToolkitTab = 'plan' | 'codegen'
type CodegenSubView = 'entries' | 'gvl' | 'st'
type ModbusDeviceDefinition = Extract<DeviceDefinition, { protocol: 'modbus-tcp' | 'modbus-rtu' }>

export interface ModbusPlanApplyItem {
  tagId: string
  address: NonNullable<TagAddress['modbus']>
}

export interface ModbusPlanApplyPayload {
  deviceId: string
  assigned: readonly ModbusPlanApplyItem[]
  assignedCount: number
}

export interface ModbusToolkitPanelProps {
  catalog: TagsJson
  initialDeviceId?: string | null
  initialTab?: ModbusToolkitTab
  initialBaseOffset?: string
  initialWordByteOrder16?: ModbusByteOrder
  initialWordByteOrder32?: ModbusByteOrder
  busy?: boolean
  signal?: AbortSignal
  planModbus?: (body: ModbusPlanRequest, signal: AbortSignal) => Promise<ModbusPlanResponse>
  generateModbusCode?: (body: ModbusCodegenRequest, signal: AbortSignal) => Promise<ModbusCodegenResponse>
  onApplyPlan: (payload: ModbusPlanApplyPayload, summary: string) => void
  onClose: () => void
}

function isAbortError(cause: unknown): boolean {
  if (cause instanceof DOMException) return cause.name === 'AbortError'
  return Boolean(cause && typeof cause === 'object' && (cause as { name?: unknown }).name === 'AbortError')
}

function combineSignals(parent: AbortSignal | undefined, local: AbortSignal): AbortSignal {
  if (!parent) return local
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([parent, local]) : local
}

function formatToolkitError(cause: unknown, fallback: string): string {
  if (cause instanceof HmiApiError) {
    const detail = cause.detail as { message?: unknown } | undefined
    if (typeof detail?.message === 'string' && detail.message.trim()) return detail.message
    if (cause.status === 403) return '当前账号无权执行该操作（需开发模式且具备工程师/管理员权限）。'
    return `${fallback}（HTTP ${cause.status}）。`
  }
  if (cause instanceof TypeError) return '无法连接上位机服务，请检查服务状态后重试。'
  if (cause instanceof Error && cause.message) return cause.message
  return fallback
}

function formatHex(offset: number): string {
  return `0x${offset.toString(16).toUpperCase().padStart(4, '0')}`
}

function formatModbusAddressCell(address: NonNullable<TagAddress['modbus']> | null | undefined, width?: number | null): string {
  if (!address) return '未分配'
  const areaLabel = MODBUS_AREA_NAMES[address.area] ?? address.area
  if (address.bitOffset !== undefined && address.bitOffset !== null) {
    const hex = address.offset >= 0x1000 ? `（${formatHex(address.offset)}）` : ''
    return `${areaLabel} ${address.offset}.${address.bitOffset}${hex}`
  }
  const span = width && width > 1 ? width : 1
  if (span > 1) {
    const end = address.offset + span - 1
    const hex = address.offset >= 0x1000 ? `（${formatHex(address.offset)}）` : ''
    return `${areaLabel} ${address.offset}–${end}${hex}`
  }
  return `${areaLabel} ${formatModbusOffset(address.offset)}`
}

function planStatusLabel(status: ModbusPlanItem['status']): string {
  switch (status) {
    case 'assigned': return '新分配'
    case 'preserved': return '保留'
    case 'skipped': return '跳过'
  }
}

function planCodecCell(item: ModbusPlanItem): string {
  const parts: string[] = []
  const order = item.address?.byteOrder ?? item.byteOrder
  const writeFunc = item.address?.writeFunc ?? item.writeFunc
  if (order) parts.push(order)
  if (writeFunc) parts.push(writeFunc.toUpperCase())
  if (item.address?.bitOffset !== undefined && item.address?.bitOffset !== null) {
    parts.push(`bit ${item.address.bitOffset}（只读）`)
  }
  return parts.length > 0 ? parts.join(' · ') : '—'
}

function planNoteCell(item: ModbusPlanItem): string {
  if (item.reason) return item.reason
  if (item.status === 'preserved') return '保留原映射地址'
  if (item.address?.bitOffset !== undefined && item.address?.bitOffset !== null) {
    return '按位打包至 16 位状态字（只读）'
  }
  if (item.address?.writeFunc) return `可写点位（${item.address.writeFunc.toUpperCase()}）`
  return '已分配无冲突地址'
}

function entryAreaAndIndex(gvlName: string, entry: ModbusCodegenEntry): { area: string; arrayRef: string } {
  const area = MODBUS_AREA_NAMES[entry.area as keyof typeof MODBUS_AREA_NAMES] ?? entry.area
  const indexText = entry.width > 1 && !entry.isRegisterBit
    ? `${entry.index}..${entry.index + entry.width - 1}`
    : String(entry.index)
  return { area, arrayRef: `${gvlName}.${entry.arrayName}[${indexText}]` }
}

function collectBounds(response: ModbusCodegenResponse): ModbusCodegenArrayBound[] {
  const { inputCoils, outputCoils, inputRegisters, outputRegisters } = response.arrayBounds
  return [inputCoils, outputCoils, inputRegisters, outputRegisters].filter(
    (item): item is ModbusCodegenArrayBound => Boolean(item),
  )
}

async function writeClipboard(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export function ModbusToolkitPanel({
  catalog,
  initialDeviceId,
  initialTab = 'plan',
  initialBaseOffset,
  initialWordByteOrder16,
  initialWordByteOrder32,
  busy = false,
  signal,
  planModbus,
  generateModbusCode,
  onApplyPlan,
  onClose,
}: ModbusToolkitPanelProps) {
  const modbusDevices = useMemo(
    () => catalog.devices.filter((device): device is ModbusDeviceDefinition => isModbusDevice(device)),
    [catalog.devices],
  )
  const tagCountsByDevice = useMemo(() => {
    const map = new Map<string, number>()
    for (const tag of catalog.tags) {
      map.set(tag.deviceId, (map.get(tag.deviceId) ?? 0) + 1)
    }
    return map
  }, [catalog.tags])

  const [activeTab, setActiveTab] = useState<ModbusToolkitTab>(() => {
    if (initialTab === 'plan' && !planModbus && generateModbusCode) return 'codegen'
    if (initialTab === 'codegen' && !generateModbusCode && planModbus) return 'plan'
    return initialTab
  })

  const [deviceId, setDeviceId] = useState<string>(() => {
    if (initialDeviceId && modbusDevices.some((item) => item.id === initialDeviceId)) {
      return initialDeviceId
    }
    return modbusDevices[0]?.id ?? ''
  })

  const normalizedInitialBase = initialBaseOffset?.trim() || '32768'

  // Tab 1 · 自动地址规划参数
  const [preset, setPreset] = useState<ModbusPlanPreset>(() =>
    parseModbusOffset(normalizedInitialBase).value === 0 ? 'generic-zero' : 'beckhoff-tf6250')
  const [planBaseOffsetText, setPlanBaseOffsetText] = useState(normalizedInitialBase)
  const [mode, setMode] = useState<ModbusPlanMode>('compact')
  const [groupGapText, setGroupGapText] = useState('10')
  const [boolMode, setBoolMode] = useState<ModbusPlanBoolMode>('packBits')
  const [scope, setScope] = useState<ModbusPlanScope>('unmappedOnly')
  const [wordByteOrder16, setWordByteOrder16] = useState<ModbusByteOrder>(initialWordByteOrder16 ?? 'ABCD')
  const [wordByteOrder32, setWordByteOrder32] = useState<ModbusByteOrder>(initialWordByteOrder32 ?? 'CDAB')
  const [planLoading, setPlanLoading] = useState(false)
  const [planError, setPlanError] = useState<string | null>(null)
  const [planResult, setPlanResult] = useState<ModbusPlanResponse | null>(null)
  const [appliedNotice, setAppliedNotice] = useState<string | null>(null)

  // Tab 2 · 倍福 GVL / ST 映射代码参数
  const [codegenBaseOffsetText, setCodegenBaseOffsetText] = useState(normalizedInitialBase)
  const [gvlName, setGvlName] = useState('GVL')
  const [pouName, setPouName] = useState('PRG_ModbusMap')
  const [sourcePrefix, setSourcePrefix] = useState('GVL_Process')
  const [includeHeartbeat, setIncludeHeartbeat] = useState(true)
  const [codegenSubView, setCodegenSubView] = useState<CodegenSubView>('entries')
  const [codegenLoading, setCodegenLoading] = useState(false)
  const [codegenError, setCodegenError] = useState<string | null>(null)
  const [codegenResult, setCodegenResult] = useState<ModbusCodegenResponse | null>(null)
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const planAbortRef = useRef<AbortController | null>(null)
  const codegenAbortRef = useRef<AbortController | null>(null)
  const planSeqRef = useRef(0)
  const codegenSeqRef = useRef(0)
  const prevCatalogRef = useRef(catalog)

  const effectiveDeviceId = useMemo(() => {
    if (deviceId && modbusDevices.some((item) => item.id === deviceId)) return deviceId
    return modbusDevices[0]?.id ?? ''
  }, [deviceId, modbusDevices])

  const minMappedOffsetForDevice = useMemo(() => {
    let min: number | null = null
    for (const tag of catalog.tags) {
      if (tag.deviceId !== effectiveDeviceId) continue
      const off = tag.address?.modbus?.offset
      if (typeof off === 'number' && Number.isInteger(off) && off >= 0) {
        if (min === null || off < min) min = off
      }
    }
    return min
  }, [catalog.tags, effectiveDeviceId])

  const selectedDevice = useMemo(
    () => modbusDevices.find((item) => item.id === effectiveDeviceId) ?? null,
    [modbusDevices, effectiveDeviceId],
  )

  function cancelPlanRequest(): void {
    planSeqRef.current += 1
    planAbortRef.current?.abort()
    planAbortRef.current = null
    setPlanLoading(false)
  }

  function cancelCodegenRequest(): void {
    codegenSeqRef.current += 1
    codegenAbortRef.current?.abort()
    codegenAbortRef.current = null
    setCodegenLoading(false)
  }

  function invalidatePlan(): void {
    cancelPlanRequest()
    setPlanResult(null)
    setPlanError(null)
    setAppliedNotice(null)
  }

  function invalidateCodegen(): void {
    cancelCodegenRequest()
    setCodegenResult(null)
    setCodegenError(null)
    setCopyFeedback(null)
  }

  // 组件卸载时中止所有在途请求，防止游离异步回写
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      planSeqRef.current += 1
      codegenSeqRef.current += 1
      planAbortRef.current?.abort()
      planAbortRef.current = null
      codegenAbortRef.current?.abort()
      codegenAbortRef.current = null
    }
  }, [])

  // 点表草稿更新时清除旧结果并中止在途请求
  useEffect(() => {
    if (prevCatalogRef.current === catalog) return
    prevCatalogRef.current = catalog
    planSeqRef.current += 1
    codegenSeqRef.current += 1
    planAbortRef.current?.abort()
    planAbortRef.current = null
    codegenAbortRef.current?.abort()
    codegenAbortRef.current = null
    setPlanLoading(false)
    setCodegenLoading(false)
    setPlanResult(null)
    setCodegenResult(null)
    setCopyFeedback(null)
  }, [catalog])

  // 若外部父级 signal 中止，同步取消本地控制器
  useEffect(() => {
    if (!signal) return
    const onAbort = () => {
      planAbortRef.current?.abort()
      codegenAbortRef.current?.abort()
    }
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    return () => signal.removeEventListener('abort', onAbort)
  }, [signal])

  const planBaseOffset = useMemo(() => parseModbusOffset(planBaseOffsetText), [planBaseOffsetText])
  const planBaseOffsetError = !planBaseOffset.ok
    ? (planBaseOffset.message ?? '起始偏移无效。')
    : planBaseOffset.value === null
      ? '请填写起始偏移（0–65535，支持 0x8000 / 16#8000）。'
      : undefined

  const groupGapParsed = useMemo(
    () => parseInteger(groupGapText, '分组留白间隔', 0, 65535),
    [groupGapText],
  )
  const groupGapError = mode === 'grouped'
    ? (!groupGapParsed.ok
      ? (groupGapParsed.message ?? '分组留白间隔无效。')
      : groupGapParsed.value === null
        ? '分组留白模式下必须填写 0–65535 的整数间隔。'
        : undefined)
    : undefined

  const codegenBaseOffset = useMemo(() => parseModbusOffset(codegenBaseOffsetText), [codegenBaseOffsetText])
  const codegenBaseOffsetError = !codegenBaseOffset.ok
    ? (codegenBaseOffset.message ?? '起始基址无效。')
    : codegenBaseOffset.value === null
      ? '请填写起始基址（0–65535，支持 0x8000 / 16#8000）。'
      : undefined
  const gvlNameError = !gvlName.trim() ? '请填写 GVL 名称（TF6250 默认值为 GVL）。' : undefined
  const pouNameError = !pouName.trim() ? '请填写 POU 名称（例如 PRG_ModbusMap）。' : undefined

  const canRunPlan = Boolean(
    planModbus
    && selectedDevice
    && !planBaseOffsetError
    && !groupGapError
    && !planLoading
    && !busy,
  )
  const canApplyPlan = Boolean(
    planResult
    && planResult.errors.length === 0
    && planResult.assignedCount > 0
    && !planLoading
    && !busy,
  )
  const canRunCodegen = Boolean(
    generateModbusCode
    && selectedDevice
    && !codegenBaseOffsetError
    && !gvlNameError
    && !pouNameError
    && !codegenLoading
    && !busy,
  )
  const codegenWarnings = useMemo(() => {
    if (!codegenResult) return []
    const skippedIds = new Set(codegenResult.skipped.map((item) => item.tagId))
    return codegenResult.warnings.filter((message) => {
      for (const id of skippedIds) {
        if (message.includes(`「${id}」已跳过`)) return false
      }
      return true
    })
  }, [codegenResult])

  function handleSelectDevice(nextId: string): void {
    setDeviceId(nextId)
    invalidatePlan()
    invalidateCodegen()
  }

  function handlePresetChange(nextPreset: ModbusPlanPreset): void {
    setPreset(nextPreset)
    if (nextPreset === 'beckhoff-tf6250') {
      setPlanBaseOffsetText('32768')
      setWordByteOrder16('ABCD')
      setWordByteOrder32('CDAB')
    } else {
      setPlanBaseOffsetText('0')
      setWordByteOrder16('ABCD')
      setWordByteOrder32('ABCD')
    }
    invalidatePlan()
  }

  async function handleRunPlan(): Promise<void> {
    if (!planModbus || !selectedDevice || planBaseOffset.value === null || planBaseOffsetError || groupGapError || busy) {
      return
    }
    if (signal?.aborted) return
    cancelPlanRequest()
    const seq = planSeqRef.current + 1
    planSeqRef.current = seq
    const controller = new AbortController()
    planAbortRef.current = controller
    const activeSignal = combineSignals(signal, controller.signal)
    setPlanLoading(true)
    setPlanError(null)
    setPlanResult(null)
    setAppliedNotice(null)

    const request: ModbusPlanRequest = {
      catalog,
      deviceId: selectedDevice.id,
      preset,
      baseOffset: planBaseOffset.value,
      mode,
      boolMode,
      scope,
      wordByteOrder16,
      wordByteOrder32,
      ...(mode === 'grouped' && groupGapParsed.value !== null ? { groupGap: groupGapParsed.value } : {}),
    }

    try {
      const response = await planModbus(request, activeSignal)
      if (!mountedRef.current || planSeqRef.current !== seq || activeSignal.aborted) return
      setPlanResult(response)
    } catch (cause) {
      if (!mountedRef.current || planSeqRef.current !== seq || activeSignal.aborted || isAbortError(cause)) return
      setPlanError(formatToolkitError(cause, '自动地址规划失败'))
    } finally {
      if (planAbortRef.current === controller) planAbortRef.current = null
      if (mountedRef.current && planSeqRef.current === seq) setPlanLoading(false)
    }
  }

  function handleApplyPlan(): void {
    if (!canApplyPlan || !planResult) return
    const summaryParts = [`新分配 ${planResult.assignedCount} 条`]
    if (planResult.preservedCount > 0) summaryParts.push(`保留 ${planResult.preservedCount} 条`)
    if (planResult.skippedCount > 0) summaryParts.push(`跳过 ${planResult.skippedCount} 条`)
    const summary = `数据源 ${planResult.deviceId} 的 Modbus 地址规划已应用到草稿（${summaryParts.join('、')}）`
    const plannedBaseOffset = planResult.baseOffset
    const assigned = planResult.items
      .filter((item): item is ModbusPlanItem & { address: NonNullable<TagAddress['modbus']> } =>
        item.status === 'assigned' && item.address !== undefined && item.address !== null)
      .map((item) => ({ tagId: item.tagId, address: structuredClone(item.address) }))
    onApplyPlan({
      deviceId: planResult.deviceId,
      assigned,
      assignedCount: planResult.assignedCount,
    }, summary)
    setCodegenBaseOffsetText(String(plannedBaseOffset))
    setPlanResult(null)
    setAppliedNotice(`${summary}，尚未自动保存。可直接切换至「倍福 GVL / ST 映射代码」生成 PLC 文件，或点击底部「保存…」写入工程。`)
  }

  async function handleRunCodegen(): Promise<void> {
    if (!generateModbusCode || !selectedDevice || codegenBaseOffset.value === null
      || codegenBaseOffsetError || gvlNameError || pouNameError || busy) {
      return
    }
    if (signal?.aborted) return
    cancelCodegenRequest()
    const seq = codegenSeqRef.current + 1
    codegenSeqRef.current = seq
    const controller = new AbortController()
    codegenAbortRef.current = controller
    const activeSignal = combineSignals(signal, controller.signal)
    setCodegenLoading(true)
    setCodegenError(null)
    setCodegenResult(null)
    setCopyFeedback(null)

    const request: ModbusCodegenRequest = {
      catalog,
      deviceId: selectedDevice.id,
      baseOffset: codegenBaseOffset.value,
      gvlName: gvlName.trim(),
      pouName: pouName.trim(),
      sourcePrefix: sourcePrefix.trim(),
      includeHeartbeat,
    }

    try {
      const response = await generateModbusCode(request, activeSignal)
      if (!mountedRef.current || codegenSeqRef.current !== seq || activeSignal.aborted) return
      setCodegenResult(response)
      setCodegenSubView('entries')
    } catch (cause) {
      if (!mountedRef.current || codegenSeqRef.current !== seq || activeSignal.aborted || isAbortError(cause)) return
      setCodegenError(formatToolkitError(cause, '生成倍福 GVL/ST 映射代码失败'))
    } finally {
      if (codegenAbortRef.current === controller) codegenAbortRef.current = null
      if (mountedRef.current && codegenSeqRef.current === seq) setCodegenLoading(false)
    }
  }

  async function handleCopy(text: string, label: string): Promise<void> {
    const ok = await writeClipboard(text)
    if (!mountedRef.current) return
    setCopyFeedback(ok ? `已复制 ${label} 到剪贴板。` : `当前浏览器不支持自动复制，请手动选中 ${label} 复制。`)
  }

  function handleDownload(filename: string, xmlContent: string): void {
    const blob = new Blob([xmlContent], { type: 'application/xml;charset=utf-8' })
    downloadBlob(filename, blob)
    setCopyFeedback(`已开始下载 ${filename}。`)
  }

  const deviceOptions = modbusDevices.map((device) => (
    <option key={device.id} value={device.id}>
      {device.id} · {protocolLabel(device.protocol)}（{tagCountsByDevice.get(device.id) ?? 0} 个变量）
    </option>
  ))

  const activeHeartbeat = selectedDevice?.modbus.heartbeat
  const arrayBounds = codegenResult ? collectBounds(codegenResult) : []

  return (
    <section className="hmi-modbus-toolkit" aria-label="Modbus 工程工具">
      <header className="hmi-modbus-toolkit__head">
        <div className="hmi-modbus-toolkit__title-wrap">
          <h3 className="hmi-modbus-toolkit__title">Modbus 工程工具</h3>
          <p className="hmi-modbus-toolkit__subtitle">
            自动无冲突地址规划与倍福 TwinCAT GVL / ST 映射代码生成（仅操作本地草稿，不自动保存）
          </p>
        </div>
        <div className="hmi-modbus-toolkit__head-actions">
          <div className="hmi-modbus-toolkit__tablist" role="tablist" aria-label="Modbus 工程工具模式">
            <button
              type="button"
              role="tab"
              className="hmi-modbus-toolkit__tab"
              aria-selected={activeTab === 'plan'}
              onClick={() => setActiveTab('plan')}
            >
              自动地址规划
            </button>
            <button
              type="button"
              role="tab"
              className="hmi-modbus-toolkit__tab"
              aria-selected={activeTab === 'codegen'}
              onClick={() => setActiveTab('codegen')}
            >
              倍福 GVL / ST 映射代码
            </button>
          </div>
          <button type="button" className="hmi-btn" disabled={busy} onClick={onClose}>
            返回数据源
          </button>
        </div>
      </header>

      {modbusDevices.length === 0 ? (
        <div className="hmi-modbus-toolkit__card">
          <p className="hmi-modbus-toolkit__empty">
            当前工程尚未配置 Modbus TCP / RTU 数据源，请先在「数据源」页添加后再使用自动规划或代码生成。
          </p>
        </div>
      ) : activeTab === 'plan' ? (
        <div role="tabpanel" aria-label="自动地址规划" className="hmi-modbus-toolkit">
          <div className="hmi-modbus-toolkit__card">
            <div className="hmi-modbus-toolkit__card-head">
              <h4 className="hmi-modbus-toolkit__card-title">规划参数</h4>
              {!planModbus ? <span className="hmi-form__error">当前服务未启用自动地址规划接口。</span> : null}
            </div>
            <div className="hmi-modbus-toolkit__grid">
              <label className="hmi-form__row">
                <span className="hmi-form__label">目标 Modbus 数据源</span>
                <select
                  className="hmi-input"
                  aria-label="规划目标数据源"
                  value={effectiveDeviceId}
                  disabled={busy}
                  onChange={(event) => handleSelectDevice(event.target.value)}
                >
                  {deviceOptions}
                </select>
              </label>

              <label className="hmi-form__row">
                <span className="hmi-form__label">预设模板</span>
                <select
                  className="hmi-input"
                  aria-label="规划预设模板"
                  value={preset}
                  disabled={busy}
                  onChange={(event) => handlePresetChange(event.target.value as ModbusPlanPreset)}
                >
                  <option value="beckhoff-tf6250">倍福 TF6250（0x8000）</option>
                  <option value="generic-zero">通用 0 起址（0）</option>
                </select>
              </label>

              <label className="hmi-form__row">
                <span className="hmi-form__label">偏移基址</span>
                <input
                  className="hmi-input hmi-input--num"
                  aria-label="规划偏移基址"
                  value={planBaseOffsetText}
                  placeholder="32768 或 0x8000"
                  spellCheck={false}
                  disabled={busy}
                  onChange={(event) => {
                    setPlanBaseOffsetText(event.target.value)
                    invalidatePlan()
                  }}
                />
                {planBaseOffsetError ? (
                  <span className="hmi-form__error" role="alert">{planBaseOffsetError}</span>
                ) : planBaseOffset.value !== null ? (
                  <span className="hmi-form__hint tabular-nums">
                    十进制 {planBaseOffset.value} · 十六进制 {formatHex(planBaseOffset.value)}
                  </span>
                ) : null}
              </label>

              <label className="hmi-form__row">
                <span className="hmi-form__label">打包模式</span>
                <select
                  className="hmi-input"
                  aria-label="地址打包模式"
                  value={mode}
                  disabled={busy}
                  onChange={(event) => {
                    setMode(event.target.value as ModbusPlanMode)
                    invalidatePlan()
                  }}
                >
                  <option value="compact">紧凑连续打包（最小化轮询块）</option>
                  <option value="grouped">按分组留白（预留扩容间隔）</option>
                </select>
              </label>

              {mode === 'grouped' ? (
                <label className="hmi-form__row">
                  <span className="hmi-form__label">分组留白间隔</span>
                  <input
                    className="hmi-input hmi-input--num"
                    aria-label="分组留白间隔"
                    value={groupGapText}
                    placeholder="10"
                    disabled={busy}
                    onChange={(event) => {
                      setGroupGapText(event.target.value)
                      invalidatePlan()
                    }}
                  />
                  {groupGapError ? (
                    <span className="hmi-form__error" role="alert">{groupGapError}</span>
                  ) : (
                    <span className="hmi-form__hint">不同分组间预留的偏移间隔，并开启新状态字。</span>
                  )}
                </label>
              ) : null}

              <label className="hmi-form__row">
                <span className="hmi-form__label">布尔点位策略</span>
                <select
                  className="hmi-input"
                  aria-label="布尔点位策略"
                  value={boolMode}
                  disabled={busy}
                  onChange={(event) => {
                    setBoolMode(event.target.value as ModbusPlanBoolMode)
                    invalidatePlan()
                  }}
                >
                  <option value="packBits">按位打包至 16 位寄存器（0–15）</option>
                  <option value="bitArea">独立线圈 / 离散输入</option>
                </select>
              </label>

              <label className="hmi-form__row">
                <span className="hmi-form__label">规划范围</span>
                <select
                  className="hmi-input"
                  aria-label="地址规划范围"
                  value={scope}
                  disabled={busy}
                  onChange={(event) => {
                    setScope(event.target.value as ModbusPlanScope)
                    invalidatePlan()
                  }}
                >
                  <option value="unmappedOnly">仅规划未分配点位</option>
                  <option value="repackAll">重排本设备全部点位</option>
                </select>
                {scope === 'repackAll' ? (
                  <span className="hmi-form__hint hmi-tagmanager__warn">将重新排布本设备已有 Modbus 地址，应用前请逐行核对。</span>
                ) : null}
              </label>

              <label className="hmi-form__row">
                <span className="hmi-form__label">16 位寄存器字节序</span>
                <select
                  className="hmi-input"
                  aria-label="16 位寄存器字节序"
                  value={wordByteOrder16}
                  disabled={busy}
                  onChange={(event) => {
                    setWordByteOrder16(event.target.value as ModbusByteOrder)
                    invalidatePlan()
                  }}
                >
                  {MODBUS_BYTE_ORDERS.map((order) => <option key={order} value={order}>{order}</option>)}
                </select>
              </label>

              <label className="hmi-form__row">
                <span className="hmi-form__label">32 位寄存器字节序</span>
                <select
                  className="hmi-input"
                  aria-label="32 位寄存器字节序"
                  value={wordByteOrder32}
                  disabled={busy}
                  onChange={(event) => {
                    setWordByteOrder32(event.target.value as ModbusByteOrder)
                    invalidatePlan()
                  }}
                >
                  {MODBUS_BYTE_ORDERS.map((order) => <option key={order} value={order}>{order}</option>)}
                </select>
              </label>
            </div>

            <div className="hmi-modbus-toolkit__actions">
              <button
                type="button"
                className="hmi-btn hmi-btn--primary"
                aria-busy={planLoading ? 'true' : undefined}
                disabled={!canRunPlan}
                onClick={() => void handleRunPlan()}
              >
                {planLoading ? '正在生成规划预览…' : '生成规划预览'}
              </button>
              <button
                type="button"
                className="hmi-btn"
                disabled={!canApplyPlan}
                onClick={handleApplyPlan}
              >
                应用规划到草稿
              </button>
            </div>
          </div>

          {planError ? (
            <div className="hmi-modbus-toolkit__banner" data-tone="error" role="alert">
              <IconWarning size={14} />
              <span>{planError}</span>
            </div>
          ) : null}

          {appliedNotice ? (
            <div className="hmi-modbus-toolkit__banner" data-tone="success" role="status">
              <span>{appliedNotice}</span>
              {generateModbusCode ? (
                <button
                  type="button"
                  className="hmi-btn hmi-btn--tiny"
                  onClick={() => setActiveTab('codegen')}
                >
                  前往生成倍福 GVL/ST 代码
                </button>
              ) : null}
            </div>
          ) : null}

          {planResult ? (
            <div className="hmi-modbus-toolkit__card">
              <div className="hmi-modbus-toolkit__card-head">
                <h4 className="hmi-modbus-toolkit__card-title">
                  规划预览 · {planResult.deviceId}（基址 {planResult.baseOffset} / {formatHex(planResult.baseOffset)}）
                </h4>
              </div>

              <div className="hmi-modbus-toolkit__stats" aria-label="规划统计摘要">
                <div className="hmi-modbus-toolkit__stat" data-tone={planResult.assignedCount > 0 ? 'good' : undefined}>
                  <span className="hmi-modbus-toolkit__stat-label">新分配</span>
                  <strong className="hmi-modbus-toolkit__stat-value">{planResult.assignedCount}</strong>
                </div>
                <div className="hmi-modbus-toolkit__stat">
                  <span className="hmi-modbus-toolkit__stat-label">保留</span>
                  <strong className="hmi-modbus-toolkit__stat-value">{planResult.preservedCount}</strong>
                </div>
                <div className="hmi-modbus-toolkit__stat" data-tone={planResult.skippedCount > 0 ? 'warn' : undefined}>
                  <span className="hmi-modbus-toolkit__stat-label">跳过</span>
                  <strong className="hmi-modbus-toolkit__stat-value">{planResult.skippedCount}</strong>
                </div>
                <div className="hmi-modbus-toolkit__stat" data-tone="accent">
                  <span className="hmi-modbus-toolkit__stat-label">预计合并读块数</span>
                  <strong className="hmi-modbus-toolkit__stat-value">{planResult.blockCountEstimate}</strong>
                </div>
              </div>

              {planResult.errors.length > 0 ? (
                <div className="hmi-modbus-toolkit__callout" data-tone="error" role="alert">
                  <strong>规划存在错误（已阻止应用到草稿）</strong>
                  <ul>
                    {planResult.errors.map((message, index) => (
                      <li key={`plan-err-${index}`}>{message}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {planResult.warnings.length > 0 ? (
                <div className="hmi-modbus-toolkit__callout" data-tone="warn" role="status">
                  <strong>规划提示（{planResult.warnings.length} 条）</strong>
                  <ul>
                    {planResult.warnings.map((message, index) => (
                      <li key={`plan-warn-${index}`}>{message}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {planResult.items.length === 0 ? (
                <p className="hmi-modbus-toolkit__empty">当前数据源下没有变量。</p>
              ) : (
                <div className="hmi-modbus-toolkit__table-wrap">
                  <table className="hmi-modbus-toolkit__table" aria-label="地址规划变更预览">
                    <thead>
                      <tr>
                        <th scope="col">变量编号</th>
                        <th scope="col">类型</th>
                        <th scope="col">操作状态</th>
                        <th scope="col">原地址</th>
                        <th scope="col">规划地址</th>
                        <th scope="col">字节序 / 写功能码</th>
                        <th scope="col">说明</th>
                      </tr>
                    </thead>
                    <tbody>
                      {planResult.items.map((item) => (
                        <tr key={item.tagId}>
                          <td className="hmi-modbus-toolkit__mono">
                            {item.tagId}
                            {item.name ? <span className="hmi-modbus-toolkit__subtext">{item.name}{item.group ? ` · ${item.group}` : ''}</span> : null}
                          </td>
                          <td className="hmi-modbus-toolkit__mono">
                            {tagTypeLabel(item.dataType)}
                            <span className="hmi-modbus-toolkit__subtext">{accessLabel(item.access)}</span>
                          </td>
                          <td>
                            <span className="hmi-modbus-toolkit__status" data-status={item.status}>
                              {planStatusLabel(item.status)}
                            </span>
                          </td>
                          <td className="hmi-modbus-toolkit__mono">
                            {formatModbusAddressCell(item.previousAddress)}
                          </td>
                          <td className="hmi-modbus-toolkit__mono">
                            {item.address ? formatModbusAddressCell(item.address, item.width) : '—'}
                          </td>
                          <td className="hmi-modbus-toolkit__mono">{planCodecCell(item)}</td>
                          <td>{planNoteCell(item)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}
        </div>
      ) : (
        <div role="tabpanel" aria-label="倍福 GVL / ST 映射代码" className="hmi-modbus-toolkit">
          <div className="hmi-modbus-toolkit__card">
            <div className="hmi-modbus-toolkit__card-head">
              <h4 className="hmi-modbus-toolkit__card-title">TwinCAT 生成参数</h4>
              {!generateModbusCode ? <span className="hmi-form__error">当前服务未启用倍福代码生成接口。</span> : null}
            </div>
            <div className="hmi-modbus-toolkit__grid">
              <label className="hmi-form__row">
                <span className="hmi-form__label">目标 Modbus 数据源</span>
                <select
                  className="hmi-input"
                  aria-label="代码生成目标数据源"
                  value={effectiveDeviceId}
                  disabled={busy}
                  onChange={(event) => handleSelectDevice(event.target.value)}
                >
                  {deviceOptions}
                </select>
              </label>

              <label className="hmi-form__row">
                <span className="hmi-form__label">起始基址</span>
                <input
                  className="hmi-input hmi-input--num"
                  aria-label="代码生成起始基址"
                  value={codegenBaseOffsetText}
                  placeholder="32768 或 0x8000"
                  spellCheck={false}
                  disabled={busy}
                  onChange={(event) => {
                    setCodegenBaseOffsetText(event.target.value)
                    invalidateCodegen()
                  }}
                />
                {codegenBaseOffsetError ? (
                  <span className="hmi-form__error" role="alert">{codegenBaseOffsetError}</span>
                ) : codegenBaseOffset.value !== null ? (
                  <span className="hmi-form__hint tabular-nums">
                    十进制 {codegenBaseOffset.value} · 十六进制 {formatHex(codegenBaseOffset.value)}
                  </span>
                ) : null}
              </label>

              <label className="hmi-form__row">
                <span className="hmi-form__label">GVL 名称</span>
                <input
                  className="hmi-input hmi-input--code"
                  aria-label="GVL 名称"
                  value={gvlName}
                  placeholder="GVL"
                  spellCheck={false}
                  disabled={busy}
                  onChange={(event) => {
                    setGvlName(event.target.value)
                    invalidateCodegen()
                  }}
                />
                {gvlNameError ? (
                  <span className="hmi-form__error" role="alert">{gvlNameError}</span>
                ) : (
                  <span className="hmi-form__hint">TF6250 官方默认映射表名为 GVL</span>
                )}
              </label>

              <label className="hmi-form__row">
                <span className="hmi-form__label">POU 名称</span>
                <input
                  className="hmi-input hmi-input--code"
                  aria-label="POU 名称"
                  value={pouName}
                  placeholder="PRG_ModbusMap"
                  spellCheck={false}
                  disabled={busy}
                  onChange={(event) => {
                    setPouName(event.target.value)
                    invalidateCodegen()
                  }}
                />
                {pouNameError ? (
                  <span className="hmi-form__error" role="alert">{pouNameError}</span>
                ) : (
                  <span className="hmi-form__hint">导入 TwinCAT 后请在 MAIN 程序中每周期调用。</span>
                )}
              </label>

              <label className="hmi-form__row">
                <span className="hmi-form__label">源变量前缀</span>
                <input
                  className="hmi-input hmi-input--code"
                  aria-label="源变量前缀"
                  value={sourcePrefix}
                  placeholder="GVL_Process"
                  spellCheck={false}
                  disabled={busy}
                  onChange={(event) => {
                    setSourcePrefix(event.target.value)
                    invalidateCodegen()
                  }}
                />
                <span className="hmi-form__hint">示例：GVL_Process.Temp</span>
              </label>
            </div>

            <div className="hmi-modbus-toolkit__check-row">
              <label className="hmi-tagmanager__check">
                <input
                  type="checkbox"
                  aria-label="包含心跳看门狗递增片段"
                  checked={includeHeartbeat}
                  disabled={busy}
                  onChange={(event) => {
                    setIncludeHeartbeat(event.target.checked)
                    invalidateCodegen()
                  }}
                />
                包含心跳看门狗递增片段
              </label>
              <span className="hmi-form__hint">
                {activeHeartbeat
                  ? `将复用数据源已配置的心跳变量「${activeHeartbeat.tagId}」（超时 ${activeHeartbeat.timeoutMs} ms），避免重复建点。`
                  : '当前数据源尚未配置心跳变量，可在「数据源」页启用 PLC 心跳监视后自动复用。'}
              </span>
            </div>

            <div className="hmi-modbus-toolkit__actions">
              <button
                type="button"
                className="hmi-btn hmi-btn--primary"
                aria-busy={codegenLoading ? 'true' : undefined}
                disabled={!canRunCodegen}
                onClick={() => void handleRunCodegen()}
              >
                {codegenLoading ? '正在生成映射代码…' : '生成映射代码'}
              </button>
            </div>
          </div>

          {codegenError ? (
            <div className="hmi-modbus-toolkit__banner" data-tone="error" role="alert">
              <IconWarning size={14} />
              <span>{codegenError}</span>
            </div>
          ) : null}

          {codegenResult ? (
            <div className="hmi-modbus-toolkit__card">
              <div className="hmi-modbus-toolkit__heartbeat" data-configured={codegenResult.heartbeat ? 'true' : 'false'}>
                {codegenResult.heartbeat ? (
                  <>
                    <strong>心跳看门狗复用</strong>
                    <span className="hmi-modbus-toolkit__mono">
                      {codegenResult.heartbeat.tagId} → {codegenResult.heartbeat.plcSymbol}（超时 {codegenResult.heartbeat.timeoutMs} ms）
                    </span>
                    {codegenResult.heartbeat.included && codegenResult.heartbeat.statement ? (
                      <code>{codegenResult.heartbeat.statement}</code>
                    ) : (
                      <span className="hmi-muted">
                        {includeHeartbeat ? '心跳点未纳入本次映射（详见下方提醒），未写入递增语句' : '已取消勾选，本次未写入递增语句'}
                      </span>
                    )}
                  </>
                ) : (
                  <span className="hmi-muted">未配置心跳看门狗（建议在「数据源」页配置 PLC 心跳监视，防止停机缓存误信）。</span>
                )}
              </div>

              <div className="hmi-modbus-toolkit__bounds" aria-label="映射数组上界">
                {arrayBounds.length > 0 ? arrayBounds.map((bound) => (
                  <span key={bound.arrayName} className="hmi-modbus-toolkit__bound-chip">
                    <span>{bound.declaration}</span>
                    <span className="hmi-modbus-toolkit__bound-count">共 {bound.count} 项</span>
                  </span>
                )) : (
                  <span className="hmi-muted">尚未生成映射数组（本数据源无可用的 Modbus 地址点位）。</span>
                )}
              </div>

              {codegenWarnings.length > 0 ? (
                <div className="hmi-modbus-toolkit__callout" data-tone="warn" role="status">
                  <strong>生成提醒（{codegenWarnings.length} 条）</strong>
                  <ul>
                    {codegenWarnings.map((message, index) => (
                      <li key={`cg-warn-${index}`}>{message}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {codegenResult.skipped.length > 0 ? (
                <div className="hmi-modbus-toolkit__callout" data-tone="warn" role="status">
                  <div className="hmi-modbus-toolkit__card-head">
                    <strong>已跳过点位（{codegenResult.skipped.length} 条）</strong>
                    {minMappedOffsetForDevice !== null
                      && codegenBaseOffset.value !== null
                      && minMappedOffsetForDevice < codegenBaseOffset.value
                      && codegenResult.skipped.some((item) => item.reason.includes('起始基址')) ? (
                        <button
                          type="button"
                          className="hmi-btn hmi-btn--tiny"
                          disabled={busy || codegenLoading}
                          onClick={() => {
                            setCodegenBaseOffsetText(String(minMappedOffsetForDevice))
                            invalidateCodegen()
                          }}
                        >
                          改用当前最小偏移（{minMappedOffsetForDevice}）
                        </button>
                      ) : null}
                  </div>
                  <ul>
                    {codegenResult.skipped.map((item) => (
                      <li key={item.tagId}>
                        <span className="hmi-modbus-toolkit__mono">{item.tagId}</span>
                        {item.name ? `（${item.name}）` : ''}：{item.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="hmi-modbus-toolkit__card-head">
                <div className="hmi-modbus-toolkit__tablist" role="tablist" aria-label="代码预览子视图">
                  <button
                    type="button"
                    role="tab"
                    className="hmi-modbus-toolkit__tab"
                    aria-selected={codegenSubView === 'entries'}
                    onClick={() => setCodegenSubView('entries')}
                  >
                    偏移核对表（{codegenResult.entries.length}）
                  </button>
                  <button
                    type="button"
                    role="tab"
                    className="hmi-modbus-toolkit__tab"
                    aria-selected={codegenSubView === 'gvl'}
                    onClick={() => setCodegenSubView('gvl')}
                  >
                    GVL 声明（.TcGVL）
                  </button>
                  <button
                    type="button"
                    role="tab"
                    className="hmi-modbus-toolkit__tab"
                    aria-selected={codegenSubView === 'st'}
                    onClick={() => setCodegenSubView('st')}
                  >
                    ST 映射程序（.TcPOU）
                  </button>
                </div>
                {copyFeedback ? <span className="hmi-form__hint" role="status">{copyFeedback}</span> : null}
              </div>

              {codegenSubView === 'entries' ? (
                codegenResult.entries.length === 0 ? (
                  <p className="hmi-modbus-toolkit__empty">当前条件下没有可生成映射的 Modbus 点位。</p>
                ) : (
                  <div className="hmi-modbus-toolkit__table-wrap">
                    <table className="hmi-modbus-toolkit__table" aria-label="偏移核对表">
                      <thead>
                        <tr>
                          <th scope="col">变量编号</th>
                          <th scope="col">PLC 源变量</th>
                          <th scope="col">区域 / 数组下标</th>
                          <th scope="col">偏移 / 十六进制</th>
                          <th scope="col">位偏移</th>
                          <th scope="col">字节序</th>
                          <th scope="col">方向</th>
                          <th scope="col">换算公式</th>
                        </tr>
                      </thead>
                      <tbody>
                        {codegenResult.entries.map((entry) => {
                          const target = entryAreaAndIndex(codegenResult.gvlName, entry)
                          const offsetSpan = entry.width > 1 && !entry.isRegisterBit
                            ? `${entry.offset}–${entry.offset + entry.width - 1}`
                            : String(entry.offset)
                          return (
                            <tr key={`${entry.tagId}-${entry.offset}-${entry.bitOffset ?? 'word'}`}>
                              <td className="hmi-modbus-toolkit__mono">
                                {entry.tagId}
                                {entry.name ? <span className="hmi-modbus-toolkit__subtext">{entry.name}</span> : null}
                              </td>
                              <td className="hmi-modbus-toolkit__mono">
                                {entry.plcSymbol}
                                <span className="hmi-modbus-toolkit__subtext">{entry.plcType}</span>
                              </td>
                              <td className="hmi-modbus-toolkit__mono">
                                {target.arrayRef}
                                <span className="hmi-modbus-toolkit__subtext">{target.area} · FC{entry.functionCode}</span>
                              </td>
                              <td className="hmi-modbus-toolkit__mono">
                                {offsetSpan}
                                <span className="hmi-modbus-toolkit__subtext">{formatHex(entry.offset)}</span>
                              </td>
                              <td className="hmi-modbus-toolkit__mono">
                                {entry.isRegisterBit && entry.bitOffset !== null && entry.bitOffset !== undefined
                                  ? `bit ${entry.bitOffset}`
                                  : '—'}
                              </td>
                              <td className="hmi-modbus-toolkit__mono">{entry.byteOrder ?? '—'}</td>
                              <td>
                                <span className="hmi-modbus-toolkit__status" data-status={entry.directionKind}>
                                  {entry.direction}
                                </span>
                              </td>
                              <td className="hmi-modbus-toolkit__mono">{entry.formula ?? '恒等'}</td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )
              ) : codegenSubView === 'gvl' ? (
                <>
                  <div className="hmi-modbus-toolkit__code-bar">
                    <span className="hmi-modbus-toolkit__mono hmi-muted">{codegenResult.gvlFileName}</span>
                    <div className="hmi-modbus-toolkit__code-actions">
                      <button
                        type="button"
                        className="hmi-btn"
                        onClick={() => void handleCopy(codegenResult.gvlDeclaration, 'GVL 声明')}
                      >
                        <IconCopy size={13} /> 复制声明
                      </button>
                      <button
                        type="button"
                        className="hmi-btn hmi-btn--primary"
                        onClick={() => handleDownload(codegenResult.gvlFileName, codegenResult.gvlXml)}
                      >
                        <IconDownload size={13} /> 下载 {codegenResult.gvlFileName}
                      </button>
                    </div>
                  </div>
                  <pre className="hmi-modbus-toolkit__code" aria-label="GVL 声明预览">
                    <code>{codegenResult.gvlDeclaration}</code>
                  </pre>
                </>
              ) : (
                <>
                  <div className="hmi-modbus-toolkit__code-bar">
                    <span className="hmi-modbus-toolkit__mono hmi-muted">{codegenResult.pouFileName}</span>
                    <div className="hmi-modbus-toolkit__code-actions">
                      <button
                        type="button"
                        className="hmi-btn"
                        onClick={() => void handleCopy(codegenResult.stProgram, 'ST 代码')}
                      >
                        <IconCopy size={13} /> 复制 ST 代码
                      </button>
                      <button
                        type="button"
                        className="hmi-btn hmi-btn--primary"
                        onClick={() => handleDownload(codegenResult.pouFileName, codegenResult.pouXml)}
                      >
                        <IconDownload size={13} /> 下载 {codegenResult.pouFileName}
                      </button>
                    </div>
                  </div>
                  <pre className="hmi-modbus-toolkit__code" aria-label="ST 映射程序预览">
                    <code>{codegenResult.stProgram || '// 暂无可生成的映射语句'}</code>
                  </pre>
                </>
              )}
            </div>
          ) : null}
        </div>
      )}
    </section>
  )
}
