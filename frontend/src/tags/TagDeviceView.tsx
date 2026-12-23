import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { IconLock, IconPlus, IconTrash } from '../app/icons'
import type { AdsTestRequest, AdsTestResponse, DeviceReadStatus } from '../contracts'
import { SectionHint } from '../components/SectionHint'
import { Tooltip } from '../components/Tooltip'
import { DataSourceStatusLight } from './DataSourceStatusLight'
import { sourceLabel } from './dataSourceStatus'
import { SourceError } from './SourceError'
import { AdsImportPanel, type AdsImportPanelProps } from './import/AdsImportPanel'
import { ADS_READ_LABEL, formatAdsError } from './import/adsTree'
import type { EditableDevice, EditableTag, ModbusByteOrder } from './tagDraft'
import { toTagsJson, canonicalJson, formatDeviceEndpoint, isBlankTagId, protocolLabel, tagsUsingDevice } from './tagDraft'
import { MODBUS_BYTE_ORDERS, parseModbusOffset, S7_CPU_OPTIONS } from './tagAddress'
import type { DeviceFormState } from './tagForm'
import { deviceFormFromDevice, deviceFormWithProtocol, parseAdsTestRequest, parseDeviceForm } from './tagForm'
import { MODBUS_BECKHOFF_HINT } from './tagType'
import { useDeviceStatus, type DeviceStatusSource } from './useDeviceStatus'

interface DeviceStatusView {
  reading?: DeviceReadStatus
  unsaved: boolean
}

const INTERVAL_HINT = '读取间隔填 1000 ms 时，上位机每秒读取一次变量。'

type AdsTestState =
  | { kind: 'idle' | 'loading' }
  | { kind: 'result'; result: AdsTestResponse }
  | { kind: 'error'; messages?: string[]; detail?: string }

function AdsTestResultCard({ result, isNew }: { result: AdsTestResponse; isNew: boolean }) {
  return (
    <div className="hmi-tagmanager__ads-test-result" data-reachable={result.reachable} role="status" aria-label="ADS 连接测试结果">
      <strong>{result.reachable
        ? isNew ? '测试通过（尚未保存，未开始持续采集）' : '测试通过（仅本次检测）'
        : '未连通，请检查 PLC 地址、端口与网络后重试。'}</strong>
      {result.reachable && result.adsState && result.adsState !== 'Run' &&
        <p>PLC 程序没有运行，请联系现场人员确认。</p>}
      <details>
        <summary>技术详情</summary>
        <div>{result.amsNetId}:{result.adsPort} · 延迟 {result.latencyMs} ms</div>
        {result.reachable && <div>ADS 状态 {result.adsState} · 符号版本 {result.symbolVersion ?? '—'} ·
          变量数量估算 {result.symbolCountEstimate ?? '—'}</div>}
        {result.diagnostic && <div>{result.diagnostic.code}：{result.diagnostic.message}</div>}
      </details>
    </div>
  )
}

function Field({ label, hint, error, unit, children }: {
  label: string
  unit?: string
  hint?: string
  error?: string
  children: ReactNode
}) {
  return (
    <div className="hmi-form__row">
      <span className="hmi-form__label">{label}</span>
      {unit ? <div className="hmi-tagmanager__number">{children}<span>{unit}</span></div> : children}
      {error ? <span className="hmi-form__error" role="alert">{error}</span> : null}
      {!error && hint ? <span className="hmi-form__hint">{hint}</span> : null}
    </div>
  )
}

export interface ModbusToolkitLaunchOptions {
  baseOffset?: string
  wordByteOrder16?: ModbusByteOrder
  wordByteOrder32?: ModbusByteOrder
}

export interface Tf6250DraftPref {
  expanded: boolean
  baseOffset: string
  wordByteOrder16: ModbusByteOrder
  wordByteOrder32: ModbusByteOrder
}

const DEFAULT_TF6250_PREF: Tf6250DraftPref = {
  expanded: false,
  baseOffset: '32768',
  wordByteOrder16: 'ABCD',
  wordByteOrder32: 'CDAB',
}

export interface TagDeviceViewProps {
  devices: readonly EditableDevice[]
  tags: readonly EditableTag[]
  statusSource: DeviceStatusSource
  unsavedDeviceIds: readonly string[]
  selectedId: string | null
  mode: 'existing' | 'new' | null
  busy: boolean
  onSelect: (id: string) => void
  onAdd: () => void
  onCreate: (device: EditableDevice, variables?: EditableTag[]) => void
  onToggle?: (id: string) => void
  onOpenFile?: (id: string) => void
  onExport?: (id: string) => void
  online?: Pick<AdsImportPanelProps, 'fetchAdsSymbols' | 'previewAdsImport' | 'validate'>
  onApply: (device: EditableDevice) => void
  onDelete: () => void
  onBack: () => void
  onCancelCreate: () => void
  /** 可选 ADS 连接测试回调；未接线时按钮禁用，保持对 TagManager 已有调用的兼容。 */
  onTestAds?: (request: AdsTestRequest, signal: AbortSignal) => Promise<AdsTestResponse>
  /** 从已有数据源读取 ADS 变量的入口，仅在表单没有待应用修改时可用。 */
  onBrowseAds?: (deviceId: string) => void
  /** 从已有 Modbus TCP 数据源跳转至地址规划与倍福 GVL/ST 代码生成工具。 */
  onOpenModbusToolkit?: (deviceId: string, tab: 'plan' | 'codegen', options?: ModbusToolkitLaunchOptions) => void
  /** 按数据源记住倍福 TF6250 辅助面板展开与偏移/字节序选项（不写盘，应用修改与返回数据源时不收起）。 */
  tf6250Prefs?: Readonly<Record<string, Tf6250DraftPref>>
  onTf6250PrefChange?: (deviceId: string, next: Tf6250DraftPref) => void
}

function DeviceTable({
  devices, tags, selectedId, onSelect, onAdd, busy, statusFor, serviceStatus,
}: Pick<TagDeviceViewProps, 'devices' | 'tags' | 'selectedId' | 'onSelect' | 'onAdd' | 'busy'> & {
  statusFor: (id: string) => DeviceStatusView
  serviceStatus: ReactNode
}) {
  return (
    <section className="hmi-tagmanager__main" aria-label="数据源表">
      <div className="hmi-tagmanager__toolbar">
        <span className="hmi-section-title">数据源与通信参数</span>
        <div className="hmi-tagmanager__toolbar-actions">
          <button type="button" className="hmi-btn hmi-btn--primary" onClick={onAdd} disabled={busy}>
            <IconPlus size={13} /> 添加数据源
          </button>
        </div>
      </div>
      {serviceStatus}
      <div className="hmi-tagmanager__table-wrap">
        <table className="hmi-tagmanager__table hmi-tagmanager__device-table">
          <thead>
            <tr>
              <th scope="col">数据源编号</th>
              <th scope="col">采集状态</th>
              <th scope="col">协议</th>
              <th scope="col">通信参数</th>
              <th scope="col">读取间隔</th>
              <th scope="col">引用变量</th>
            </tr>
          </thead>
          <tbody>
            {devices.map((device) => {
              const count = tagsUsingDevice(tags, device.id).length
              const selected = device.id === selectedId
              return (
                <tr
                  key={device.id}
                  data-device-row="true"
                  aria-selected={selected}
                  tabIndex={selected || devices[0]?.id === device.id ? 0 : -1}
                  onClick={() => onSelect(device.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      onSelect(device.id)
                    }
                  }}
                >
                  <td className="tabular-nums hmi-tagmanager__id">{device.id}</td>
                  <td><DataSourceStatusLight device={device} {...statusFor(device.id)} /></td>
                  <td>{protocolLabel(device.protocol)}</td>
                  <Tooltip content={formatDeviceEndpoint(device)}>
                    <td className="hmi-tagmanager__address">{formatDeviceEndpoint(device)}</td>
                  </Tooltip>
                  <td className="tabular-nums">{device.pollIntervalMs ? `${device.pollIntervalMs} ms` : '默认'}</td>
                  <td className="tabular-nums">{count}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="hmi-tagmanager__pager">
        <span className="hmi-muted">共 {devices.length} 个数据源；删除数据源会立即保存，被草稿变量引用时不能删除。</span>
      </div>
    </section>
  )
}

function DeviceForm({
  device, devices, tags, isNew, busy, status, serviceStatus, onEdited, onCreate, onApply, onDelete, onCancel, onBack,
  onTestAds, onBrowseAds, onOpenModbusToolkit, onOpenFile, onExport, onToggle, online, simulatorMode,
  initialTf6250Pref, onTf6250PrefChange,
}: Pick<TagDeviceViewProps, 'devices' | 'tags' | 'busy' | 'onCreate' | 'onApply' | 'onDelete' | 'onBack' |
  'onTestAds' | 'onBrowseAds' | 'onOpenModbusToolkit' | 'onOpenFile' | 'onExport' | 'onToggle' | 'online'> & {
  device: EditableDevice
  isNew: boolean
  simulatorMode?: boolean
  status: DeviceStatusView
  serviceStatus: ReactNode
  onEdited?: (edited: boolean) => void
  onCancel: () => void
  initialTf6250Pref?: Tf6250DraftPref
  onTf6250PrefChange?: (next: Tf6250DraftPref) => void
}) {
  const [step, setStep] = useState<'connection' | 'variables' | 'confirm'>('connection')
  const [candidate, setCandidate] = useState<EditableDevice>()
  const [variables, setVariables] = useState<EditableTag[]>([])
  const temporaryCatalog = useMemo(() => candidate && toTagsJson({
    schemaVersion: '1.0', devices: [...devices, candidate], tags: [...tags],
  }), [candidate, devices, tags])
  const [form, setForm] = useState<DeviceFormState>(() => deviceFormFromDevice(device))
  const [errors, setErrors] = useState<ReturnType<typeof parseDeviceForm>['errors']>([])
  const [adsTest, setAdsTest] = useState<AdsTestState>({ kind: 'idle' })
  const [tf6250Pref, setTf6250Pref] = useState<Tf6250DraftPref>(() => initialTf6250Pref ?? DEFAULT_TF6250_PREF)
  const [tf6250Applied, setTf6250Applied] = useState(false)
  const tf6250Expanded = tf6250Pref.expanded
  const tf6250BaseOffset = tf6250Pref.baseOffset
  const tf6250Order16 = tf6250Pref.wordByteOrder16
  const tf6250Order32 = tf6250Pref.wordByteOrder32
  function updateTf6250Pref(patchPref: Partial<Tf6250DraftPref>): void {
    setTf6250Pref((current) => {
      const next = { ...current, ...patchPref }
      onTf6250PrefChange?.(next)
      return next
    })
  }
  const setTf6250Expanded = (value: boolean | ((current: boolean) => boolean)) => {
    setTf6250Pref((current) => {
      const expanded = typeof value === 'function' ? value(current.expanded) : value
      const next = { ...current, expanded }
      onTf6250PrefChange?.(next)
      return next
    })
  }
  const setTf6250BaseOffset = (baseOffset: string) => updateTf6250Pref({ baseOffset })
  const setTf6250Order16 = (wordByteOrder16: ModbusByteOrder) => updateTf6250Pref({ wordByteOrder16 })
  const setTf6250Order32 = (wordByteOrder32: ModbusByteOrder) => updateTf6250Pref({ wordByteOrder32 })
  const testAbortRef = useRef<AbortController | null>(null)
  const tf6250SectionRef = useRef<HTMLElement | null>(null)
  const prevTf6250ExpandedRef = useRef(tf6250Expanded)
  useEffect(() => {
    if (tf6250Expanded && !prevTf6250ExpandedRef.current) {
      tf6250SectionRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
    }
    prevTf6250ExpandedRef.current = tf6250Expanded
  }, [tf6250Expanded])
  const usage = useMemo(() => tagsUsingDevice(tags, device.id), [tags, device.id])
  const heartbeatTags = useMemo(
    () => usage.filter((tag) => (tag.access === 'ro' || tag.access === 'rw') && !isBlankTagId(tag.id)),
    [usage],
  )
  const heartbeatTagInvalid = form.heartbeatTagId !== ''
    && !heartbeatTags.some((tag) => tag.id === form.heartbeatTagId)

  useEffect(() => () => {
    const controller = testAbortRef.current
    testAbortRef.current = null
    controller?.abort()
  }, [device.id])

  function stopAdsTest(clearResult: boolean): void {
    const controller = testAbortRef.current
    testAbortRef.current = null
    controller?.abort()
    if (clearResult) {
      setAdsTest((current) => (current.kind === 'idle' ? current : { kind: 'idle' }))
    }
  }

  function updateForm(next: DeviceFormState): void {
    setForm(next)
    setErrors([])
    onEdited?.(canonicalJson(next) !== canonicalJson(deviceFormFromDevice(device)))
  }

  function patch<K extends keyof DeviceFormState>(key: K, value: DeviceFormState[K]): void {
    updateForm({ ...form, [key]: value })
  }

  type AdsFormKey =
    | 'adsAmsNetId' | 'adsPort' | 'adsTargetHost' | 'adsTimeoutMs' | 'adsReadBatchSize' | 'adsExcludeSystemVars'

  function patchAds<K extends AdsFormKey>(key: K, value: DeviceFormState[K]): void {
    stopAdsTest(true)
    patch(key, value)
  }

  function handleTestAds(): void {
    if (!onTestAds || busy) return
    const parsed = parseAdsTestRequest(form)
    stopAdsTest(false)
    if (!parsed.request) {
      setAdsTest({ kind: 'error', messages: parsed.errors.map((issue) => issue.message) })
      return
    }
    const controller = new AbortController()
    testAbortRef.current = controller
    setAdsTest({ kind: 'loading' })
    let pending: Promise<AdsTestResponse>
    try {
      pending = onTestAds(parsed.request, controller.signal)
    } catch (cause) {
      if (testAbortRef.current === controller) testAbortRef.current = null
      setAdsTest({ kind: 'error', detail: formatAdsError(cause) })
      return
    }
    void pending.then((result) => {
      if (controller.signal.aborted || testAbortRef.current !== controller) return
      testAbortRef.current = null
      setAdsTest({ kind: 'result', result })
    }, (cause: unknown) => {
      if (controller.signal.aborted || testAbortRef.current !== controller) return
      testAbortRef.current = null
      setAdsTest({ kind: 'error', detail: formatAdsError(cause) })
    })
  }

  function handleBrowseAds(): void {
    if (!onBrowseAds || busy || adsFormDirty) return
    onBrowseAds(device.id)
  }

  function changeHeartbeatTag(tagId: string): void {
    if (!tagId) {
      updateForm({ ...form, heartbeatTagId: '', heartbeatTimeoutMs: '' })
      return
    }
    updateForm({
      ...form,
      heartbeatTagId: tagId,
      heartbeatTimeoutMs: form.heartbeatTimeoutMs.trim() ? form.heartbeatTimeoutMs : '3000',
    })
  }

  function applyBeckhoffTf6250Preset(): void {
    if (form.protocol !== 'modbus-tcp') return
    const next: DeviceFormState = {
      ...form,
      pollIntervalMs: '500',
      modbusPort: '502',
      modbusUnitId: '1',
      ...(form.heartbeatTagId && !form.heartbeatTimeoutMs.trim() ? { heartbeatTimeoutMs: '3000' } : {}),
    }
    updateTf6250Pref({
      expanded: true,
      baseOffset: '32768',
      wordByteOrder16: 'ABCD',
      wordByteOrder32: 'CDAB',
    })
    updateForm(next)
    setTf6250Applied(true)
  }

  function submit(selectVariables = false): void {
    const { errors, device: next } = parseDeviceForm(form, isNew ? undefined : device.id)
    setErrors(errors)
    if (!next) return
    if (!isNew) {
      onApply(next)
      return
    }
    if (devices.some(item => item.id === next.id)) {
      setErrors([{ field: 'device.id', message: '数据源编号已存在，请换一个编号。' }])
      return
    }
    setCandidate({ ...next, enabled: false })
    setVariables([])
    setStep(selectVariables ? 'variables' : 'confirm')
  }

  const tf6250BaseParsed = parseModbusOffset(tf6250BaseOffset)
  const tf6250BaseError = tf6250BaseParsed.value === null
    ? '偏移基址需为 0–65535（支持十进制或 0x8000）。'
    : undefined
  const tf6250BaseHint = tf6250BaseParsed.value !== null
    ? `十进制 ${tf6250BaseParsed.value} · 0x${tf6250BaseParsed.value.toString(16).toUpperCase().padStart(4, '0')}`
    : undefined
  const error = (field: string) => errors.find((issue) => issue.field === field)?.message
  const adsTestLoading = adsTest.kind === 'loading'
  const adsFormDirty = canonicalJson(form) !== canonicalJson(deviceFormFromDevice(device))
  const browseAdsDisabled = busy || adsFormDirty || !onBrowseAds
  const canChoose = isNew && online && form.protocol === 'beckhoff-ads' && adsTest.kind === 'result' && adsTest.result.reachable
  const unsupported = form.protocol === 'modbus-rtu'
  const simulatedPlc = isNew && simulatorMode && form.protocol !== 'simulator'
  const acquisitionNotice = (unsupported || simulatedPlc) && (
    <p className="hmi-tagmanager__warn" role="status">
      {simulatedPlc && <><strong>当前工程为仿真模式。</strong>保存后不会持续读取真实 PLC 数据，状态灯将保持“未采集”。</>}
      {unsupported
        ? <>当前服务不支持「{protocolLabel(form.protocol)}」现场采集。</>
        : '如需采集现场实时值，请在工程配置中切换到现场数据模式。'}
    </p>
  )
  const displayedDevice = adsFormDirty || isNew
    ? parseDeviceForm(form).device ?? { id: form.id, protocol: form.protocol, enabled: false }
    : device
  if (isNew && step !== 'connection' && candidate && temporaryCatalog) {
    return (
      <section className="hmi-source-wizard" aria-label="添加数据源">
        <header className="hmi-tagmanager__toolbar">
          <strong>{step === 'variables' ? ADS_READ_LABEL : '确认保存'}</strong>
          <button type="button" className="hmi-btn" disabled={busy}
            onClick={() => {
              setCandidate(undefined)
              setVariables([])
              setStep('connection')
            }}>返回连接参数</button>
        </header>
        {online && (step === 'variables' || variables.length > 0) && (
          <div className="hmi-tagmanager__import" hidden={step !== 'variables'}>
            <AdsImportPanel {...online} catalog={temporaryCatalog} lockedDeviceId={candidate.id} embedded
              onCancel={onCancel}
              onApply={next => {
                setVariables(next.tags.filter(tag => tag.deviceId === candidate.id) as EditableTag[])
                setStep('confirm')
              }} />
          </div>
        )}
        {step === 'confirm' && (
          <div className="hmi-source-review">
            <div className="hmi-tagmanager__inline">
              <strong>数据源：{sourceLabel(candidate)}</strong>
              <DataSourceStatusLight device={candidate} unsaved />
            </div>
            <div>已选 {variables.length} 个变量</div>
            {variables.length === 0 && <p className="hmi-muted">还没有变量。添加可读变量后才能看到读数。</p>}
            {canChoose && <button className="hmi-btn" type="button" disabled={busy}
              onClick={() => setStep('variables')}>{variables.length ? '选择变量' : ADS_READ_LABEL}</button>}
            <p className="hmi-muted">只保存本数据源和所选变量。其他草稿保持不变。</p>
            {acquisitionNotice}
            <div className="hmi-tagmanager__inline">
              <button type="button" className="hmi-btn" disabled={busy} onClick={onCancel}>取消</button>
              <Tooltip content="保存配置，暂时不读取变量">
                <button type="button" className="hmi-btn" disabled={busy}
                  onClick={() => onCreate({ ...candidate, enabled: false }, variables)}>仅保存配置</button>
              </Tooltip>
              <Tooltip content={unsupported
                ? '保存并启用此数据源，当前服务不支持该协议的现场采集'
                : simulatedPlc
                  ? '保存并启用此数据源，切换到现场数据模式后才会持续读取 PLC 数据'
                  : '保存后由上位机读取变量，不会启停 PLC'}>
                <button type="button" className="hmi-btn hmi-btn--primary" disabled={busy}
                  onClick={() => onCreate({ ...candidate, enabled: true }, variables)}>保存并开始采集</button>
              </Tooltip>
            </div>
          </div>
        )}
      </section>
    )
  }

  return (
    <aside className="hmi-tagmanager__detail" data-new={isNew || undefined} aria-label={isNew ? '添加数据源' : '数据源属性'}>
      <header className="hmi-tagmanager__detail-head">
        <button type="button" className="hmi-btn hmi-btn--tiny hmi-tagmanager__back" disabled={busy} onClick={onBack}>返回列表</button>
        <div className="hmi-tagmanager__detail-title">
          <span className="hmi-tagmanager__detail-name">{isNew ? '添加数据源' : device.id}</span>
          {!isNew && <span className="hmi-tagmanager__detail-id">{protocolLabel(device.protocol)}</span>}
        </div>
        <DataSourceStatusLight device={displayedDevice} {...status} />
        {!isNew && (
          <Tooltip content="删除数据源">
            <button type="button" className="hmi-icon-btn" aria-label="删除数据源" onClick={onDelete}
              disabled={busy || usage.length > 0}><IconTrash size={14} /></button>
          </Tooltip>
        )}
      </header>
      <fieldset className="hmi-tagmanager__detail-scroll" disabled={busy}>
        <div className="hmi-tagmanager__device-service-mobile">{serviceStatus}</div>
        {!isNew && status.unsaved && !adsFormDirty &&
          <p className="hmi-tagmanager__warn">通信参数尚未保存。请先保存再切换采集状态。</p>}
        {!isNew && (
          <div className="hmi-tagmanager__inline">
            {onToggle && <Tooltip content="只影响上位机对本数据源的读取，不会启停 PLC">
              <button type="button" className="hmi-btn" disabled={busy || adsFormDirty || status.unsaved}
                onClick={() => onToggle(device.id)}>{device.enabled ? '暂停采集' : '恢复采集'}</button>
            </Tooltip>}
            {onOpenFile && <button type="button" className="hmi-btn" disabled={busy || adsFormDirty}
              onClick={() => onOpenFile(device.id)}>导入文件</button>}
            {onExport && <button type="button" className="hmi-btn" disabled={busy || adsFormDirty}
              onClick={() => onExport(device.id)}>导出本数据源</button>}
          </div>
        )}
        {!isNew ? (
          <div className="hmi-tagmanager__lock">
            <IconLock size={13} />
            <span>{adsFormDirty ? '请先应用修改或重置表单。' : '数据源编号保存后不可修改。'}</span>
          </div>
        ) : null}
        <div className="hmi-tagmanager__section-head">
          <span className="hmi-section-title">
            基本参数
            <SectionHint label="基本参数" content={form.protocol === 'modbus-tcp'
              ? `${INTERVAL_HINT}\n${MODBUS_BECKHOFF_HINT}` : INTERVAL_HINT} />
          </span>
        </div>
        <div className="hmi-tagmanager__grid2">
          <Field label="数据源编号" error={error('device.id')}>
            <input
              className="hmi-input hmi-input--code"
              aria-label="数据源编号" value={form.id}
              autoFocus={isNew}
              disabled={!isNew}
              spellCheck={false}
              placeholder="例如 plc-s7-2"
              onChange={(event) => patch('id', event.target.value)}
            />
          </Field>
          <Field label="协议">
            <select
              className="hmi-input"
              aria-label="数据源协议"
              value={form.protocol}
              onChange={(event) => {
                const protocol = event.target.value as DeviceFormState['protocol']
                if (protocol !== 'beckhoff-ads') stopAdsTest(true)
                if (protocol !== 'modbus-tcp') {
                  setTf6250Applied(false)
                  setTf6250Expanded(false)
                }
                updateForm(deviceFormWithProtocol(form, protocol))
              }}
            >
              <option value="modbus-tcp">Modbus TCP</option>
              <option value="modbus-rtu">Modbus RTU</option>
              <option value="beckhoff-ads">倍福 ADS</option>
              <option value="s7">西门子 S7</option>
              <option value="simulator">模拟器</option>
            </select>
          </Field>
          <Field label="读取间隔" unit="ms" error={error('device.poll')}>
            <input aria-label="读取间隔" className="hmi-input hmi-input--num" value={form.pollIntervalMs}
              onChange={(event) => patch('pollIntervalMs', event.target.value)} />
          </Field>
        </div>

        {acquisitionNotice}
        {form.protocol === 'simulator'
          ? <p className="hmi-muted">模拟器使用工程内置数据。</p>
          : null}

        {form.protocol === 'beckhoff-ads'
          ? (
            <section className="hmi-tagmanager__section hmi-tagmanager__ads" aria-label="倍福 ADS 参数">
              <div className="hmi-tagmanager__section-head">
                <span className="hmi-section-title">
                  倍福 ADS 通信参数
                  <SectionHint label="倍福 ADS 通信参数"
                    content="PLC 与上位机服务同机时可填 local，远程填六段 AMS NetID。主机备注不参与连接。通常可隐藏 TwinCAT 系统变量。" />
                </span>
                <span className="hmi-muted">只读 · 仅限获准的地址和端口</span>
              </div>
              <div className="hmi-tagmanager__grid2">
                <Field
                  label="AMS NetID"
                  error={error('device.adsAmsNetId')}
                >
                  <input
                    className="hmi-input hmi-input--code"
                    aria-label="AMS NetID"
                    value={form.adsAmsNetId}
                    placeholder="127.0.0.1.1.1"
                    spellCheck={false}
                    onChange={(event) => patchAds('adsAmsNetId', event.target.value)}
                  />
                </Field>
                <Field
                  label="ADS 端口"
                  error={error('device.adsPort')}
                >
                  <input
                    className="hmi-input hmi-input--num"
                    aria-label="ADS 端口"
                    value={form.adsPort}
                    placeholder="851"
                    onChange={(event) => patchAds('adsPort', event.target.value)}
                  />
                </Field>
                <Field
                  label="目标主机备注"
                  error={error('device.adsTargetHost')}
                >
                  <input
                    className="hmi-input"
                    aria-label="目标主机备注"
                    value={form.adsTargetHost}
                    placeholder="可选，如 192.168.1.30"
                    onChange={(event) => patchAds('adsTargetHost', event.target.value)}
                  />
                </Field>
                <Field
                  label="超时" unit="ms"
                  error={error('device.adsTimeoutMs')}
                >
                  <input
                    className="hmi-input hmi-input--num"
                    aria-label="ADS 超时（毫秒）"
                    value={form.adsTimeoutMs}
                    placeholder="2000"
                    onChange={(event) => patchAds('adsTimeoutMs', event.target.value)}
                  />
                </Field>
                <Field
                  label="每批变量数" unit="条"
                  error={error('device.adsReadBatchSize')}
                >
                  <input
                    className="hmi-input hmi-input--num"
                    aria-label="每批变量数"
                    value={form.adsReadBatchSize}
                    placeholder="250"
                    onChange={(event) => patchAds('adsReadBatchSize', event.target.value)}
                  />
                </Field>
              </div>
              <label className="hmi-tagmanager__check">
                <input
                  type="checkbox"
                  aria-label="默认隐藏系统变量"
                  checked={form.adsExcludeSystemVars}
                  onChange={(event) => patchAds('adsExcludeSystemVars', event.target.checked)}
                />
                默认隐藏系统变量
              </label>
              <div className="hmi-tagmanager__ads-test-bar">
                <Tooltip content="仅检测连接，不会开始持续采集">
                  <button
                    type="button"
                    className="hmi-btn"
                    aria-busy={adsTestLoading ? 'true' : undefined}
                    disabled={busy || adsTestLoading || !onTestAds}
                    onClick={handleTestAds}
                  >
                    {adsTestLoading ? '测试中…' : '测试连接'}
                  </button>
                </Tooltip>
                {!isNew && onBrowseAds ? (
                  <button
                    type="button"
                    className="hmi-btn"
                    disabled={browseAdsDisabled}
                    onClick={handleBrowseAds}
                  >
                    {ADS_READ_LABEL}
                  </button>
                ) : null}
                {canChoose && <button type="button" className="hmi-btn hmi-btn--primary"
                  disabled={busy} onClick={() => submit(true)}>{ADS_READ_LABEL}</button>}
              </div>
              {!isNew && onBrowseAds && adsFormDirty
                ? (
                  <p className="hmi-form__hint hmi-tagmanager__warn" role="status">
                    请先点击「应用修改」再读取变量。
                  </p>
                )
                : null}
              {!isNew && onBrowseAds && !adsFormDirty && busy
                ? (
                  <p className="hmi-form__hint" role="status">
                    正在保存或校验，请稍候再读取变量。
                  </p>
                )
                : null}
              {!onTestAds
                ? <p className="hmi-form__hint">当前服务不支持测试连接。</p>
                : null}
              {adsTestLoading
                ? <p className="hmi-tagmanager__ads-test hmi-muted" role="status">正在测试 ADS 连接…</p>
                : null}
              {adsTest.kind === 'error'
                ? (
                  <div className="hmi-tagmanager__ads-test-result" data-reachable="false" role="alert">
                    <div className="hmi-tagmanager__ads-result-head">
                      <strong>ADS 连接测试未通过</strong>
                    </div>
                    {adsTest.detail && <SourceError detail={adsTest.detail} />}
                    <ul className="hmi-tagmanager__error-list">
                      {adsTest.messages?.map((message, index) => <li key={`${index}-${message}`}>{message}</li>)}
                    </ul>
                  </div>
                )
                : null}
              {adsTest.kind === 'result' ? <AdsTestResultCard result={adsTest.result} isNew={isNew} /> : null}
            </section>
          )
          : null}

        {form.protocol === 's7'
          ? (
            <div className="hmi-tagmanager__grid2">
              <Field label="CPU / 型号" error={error('device.s7cpu')}>
                <select
                  className="hmi-input"
                  aria-label="CPU / 型号"
                  value={form.s7cpu}
                  onChange={(event) => patch('s7cpu', event.target.value)}
                >
                  {!form.s7cpu && <option value="">请选择 CPU 型号</option>}
                  {form.s7cpu && !(S7_CPU_OPTIONS as readonly string[]).includes(form.s7cpu) && (
                    <option value={form.s7cpu}>{form.s7cpu}</option>
                  )}
                  {S7_CPU_OPTIONS.map((cpu) => (
                    <option key={cpu} value={cpu}>{cpu}</option>
                  ))}
                </select>
              </Field>
              <Field label="PLC 地址" error={error('device.s7host')}>
                <input
                  className="hmi-input"
                  aria-label="PLC 地址"
                  value={form.s7host}
                  placeholder="192.168.1.10"
                  onChange={(event) => patch('s7host', event.target.value)}
                />
              </Field>
              <Field label="端口" error={error('device.s7port')}>
                <input
                  className="hmi-input hmi-input--num"
                  aria-label="S7 端口"
                  value={form.s7port}
                  placeholder="102"
                  onChange={(event) => patch('s7port', event.target.value)}
                />
              </Field>
              <Field label="机架号" error={error('device.s7rack')}>
                <input
                  className="hmi-input hmi-input--num"
                  aria-label="机架号"
                  value={form.s7rack}
                  onChange={(event) => patch('s7rack', event.target.value)}
                />
              </Field>
              <Field label="槽号" error={error('device.s7slot')}>
                <input
                  className="hmi-input hmi-input--num"
                  aria-label="槽号"
                  value={form.s7slot}
                  onChange={(event) => patch('s7slot', event.target.value)}
                />
              </Field>
              <Field label="超时" unit="ms" error={error('device.s7timeoutMs')}>
                <input
                  className="hmi-input hmi-input--num"
                  aria-label="S7 超时（毫秒）"
                  value={form.s7timeoutMs}
                  placeholder="3000"
                  onChange={(event) => patch('s7timeoutMs', event.target.value)}
                />
              </Field>
            </div>
          )
          : null}

        {form.protocol === 'modbus-tcp'
          ? (
            <div className="hmi-tagmanager__grid2">
              <Field label="主机地址" error={error('device.modbusHost')}>
                <input className="hmi-input" aria-label="主机地址" value={form.modbusHost} placeholder="192.168.1.20" onChange={(event) => patch('modbusHost', event.target.value)} />
              </Field>
              <Field label="端口" error={error('device.modbusPort')}>
                <input className="hmi-input hmi-input--num" aria-label="端口" value={form.modbusPort} onChange={(event) => patch('modbusPort', event.target.value)} />
              </Field>
              <Field label="站号（Unit ID）" error={error('device.modbusUnitId')}>
                <input className="hmi-input hmi-input--num" aria-label="站号" value={form.modbusUnitId} onChange={(event) => patch('modbusUnitId', event.target.value)} />
              </Field>
            </div>
          )
          : null}

        {form.protocol === 'modbus-rtu'
          ? (
            <div className="hmi-tagmanager__grid2">
              <Field label="串口" error={error('device.serialPort')}>
                <input className="hmi-input" value={form.serialPort} placeholder="COM1" onChange={(event) => patch('serialPort', event.target.value)} />
              </Field>
              <Field label="波特率" error={error('device.baudRate')}>
                <input className="hmi-input hmi-input--num" value={form.baudRate} onChange={(event) => patch('baudRate', event.target.value)} />
              </Field>
              <Field label="站号（Unit ID）" error={error('device.modbusUnitId')}>
                <input className="hmi-input hmi-input--num" aria-label="站号" value={form.modbusUnitId} onChange={(event) => patch('modbusUnitId', event.target.value)} />
              </Field>
              <Field label="数据位">
                <select className="hmi-input" value={form.dataBits} onChange={(event) => patch('dataBits', event.target.value as '7' | '8')}>
                  <option value="8">8</option>
                  <option value="7">7</option>
                </select>
              </Field>
              <Field label="校验">
                <select className="hmi-input" value={form.parity} onChange={(event) => patch('parity', event.target.value as DeviceFormState['parity'])}>
                  <option value="none">无</option>
                  <option value="even">偶校验</option>
                  <option value="odd">奇校验</option>
                </select>
              </Field>
              <Field label="停止位">
                <select className="hmi-input" value={form.stopBits} onChange={(event) => patch('stopBits', event.target.value as '1' | '2')}>
                  <option value="1">1</option>
                  <option value="2">2</option>
                </select>
              </Field>
            </div>
          )
          : null}

        {form.protocol === 's7' || form.protocol === 'modbus-tcp' || form.protocol === 'modbus-rtu'
          ? (
            <>
              <section className="hmi-tagmanager__section hmi-tagmanager__heartbeat" aria-label="PLC 心跳监视">
                <div className="hmi-tagmanager__section-head">
                  <span className="hmi-section-title">
                    PLC 心跳监视（可选）
                    <SectionHint label="PLC 心跳监视" content="选择本数据源中定期变化的可读变量。超时时间应长于变量的变化周期。" />
                  </span>
                </div>
                <div className="hmi-tagmanager__grid2">
                  <Field label="PLC 心跳变量" error={error('device.heartbeatTagId')}>
                    <select
                      className="hmi-input"
                      aria-label="PLC 心跳变量"
                      value={form.heartbeatTagId}
                      onChange={(event) => changeHeartbeatTag(event.target.value)}
                    >
                      <option value="">不启用</option>
                      {heartbeatTags.map((tag) => (
                        <option key={tag.id} value={tag.id}>{tag.id} · {tag.name}</option>
                      ))}
                      {heartbeatTagInvalid
                        ? <option value={form.heartbeatTagId}>{form.heartbeatTagId}（当前引用无效）</option>
                        : null}
                    </select>
                  </Field>
                  <Field label="心跳超时" unit="ms" error={error('device.heartbeatTimeoutMs')} hint="500–300000 ms">
                    <input
                      className="hmi-input hmi-input--num"
                      aria-label="心跳超时（毫秒）"
                      value={form.heartbeatTimeoutMs}
                      placeholder="3000"
                      onChange={(event) => patch('heartbeatTimeoutMs', event.target.value)}
                    />
                  </Field>
                </div>
                {heartbeatTagInvalid
                  ? <p className="hmi-form__hint hmi-tagmanager__warn">当前心跳变量不在本数据源的可读变量中，请重新选择或改为“不启用”。</p>
                  : !form.heartbeatTagId && heartbeatTags.length === 0
                    ? <p className="hmi-form__hint">请先在「全部变量」中添加可读变量。</p>
                    : null}
              </section>

              {form.protocol === 'modbus-tcp' ? (
                <section ref={tf6250SectionRef} className="hmi-tagmanager__section hmi-tagmanager__tf6250" aria-label="倍福 TF6250 辅助配置">
                  <div className="hmi-tagmanager__section-head">
                    <label className="hmi-tagmanager__check hmi-tagmanager__tf6250-toggle">
                      <input
                        type="checkbox"
                        aria-label="使用倍福 TF6250 辅助配置"
                        checked={tf6250Expanded}
                        disabled={busy}
                        onChange={(event) => setTf6250Expanded(event.target.checked)}
                      />
                      <span className="hmi-section-title">倍福 TF6250 辅助配置（可选）</span>
                    </label>
                    <button
                      type="button"
                      className="hmi-btn hmi-btn--tiny"
                      disabled={busy}
                      aria-expanded={tf6250Expanded}
                      onClick={() => setTf6250Expanded((current) => !current)}
                    >
                      {tf6250Expanded ? '收起' : '展开'}
                    </button>
                  </div>
                  {tf6250Expanded ? (
                    <div className="hmi-tagmanager__tf6250-body">
                      <div className="hmi-tagmanager__grid3">
                        <Field label="默认偏移基址" error={tf6250BaseError} hint={tf6250BaseHint}>
                          <input
                            className="hmi-input hmi-input--num"
                            aria-label="TF6250 偏移基址"
                            value={tf6250BaseOffset}
                            placeholder="32768 或 0x8000"
                            spellCheck={false}
                            disabled={busy}
                            onChange={(event) => setTf6250BaseOffset(event.target.value)}
                          />
                        </Field>
                        <Field label="16 位字节序">
                          <select
                            className="hmi-input"
                            aria-label="TF6250 16 位字节序"
                            value={tf6250Order16}
                            disabled={busy}
                            onChange={(event) => setTf6250Order16(event.target.value as ModbusByteOrder)}
                          >
                            {MODBUS_BYTE_ORDERS.map((order) => <option key={order} value={order}>{order}</option>)}
                          </select>
                        </Field>
                        <Field label="32 位字节序">
                          <select
                            className="hmi-input"
                            aria-label="TF6250 32 位字节序"
                            value={tf6250Order32}
                            disabled={busy}
                            onChange={(event) => setTf6250Order32(event.target.value as ModbusByteOrder)}
                          >
                            {MODBUS_BYTE_ORDERS.map((order) => <option key={order} value={order}>{order}</option>)}
                          </select>
                        </Field>
                      </div>
                      <div className="hmi-tagmanager__inline">
                        <button
                          type="button"
                          className="hmi-btn"
                          disabled={busy}
                          onClick={applyBeckhoffTf6250Preset}
                        >
                          套用倍福 TF6250 建议参数
                        </button>
                        {!isNew && onOpenModbusToolkit ? (
                          <button
                            type="button"
                            className="hmi-btn hmi-btn--primary"
                            disabled={busy || adsFormDirty || Boolean(tf6250BaseError)}
                            onClick={() => onOpenModbusToolkit(device.id, 'plan', {
                              baseOffset: tf6250BaseOffset,
                              wordByteOrder16: tf6250Order16,
                              wordByteOrder32: tf6250Order32,
                            })}
                          >
                            打开地址规划与 GVL/ST 代码工具 →
                          </button>
                        ) : null}
                      </div>
                      {tf6250Applied ? (
                        <p className="hmi-form__hint" role="status">
                          已套用：端口 502 · 站号 1 · 间隔 500 ms · 基址 0x8000 · 16 位 ABCD / 32 位 CDAB{isNew ? '。' : '，请点击「应用修改」写入草稿。'}
                        </p>
                      ) : null}
                      {!isNew && onOpenModbusToolkit && adsFormDirty ? (
                        <p className="hmi-form__hint hmi-tagmanager__warn" role="status">
                          请先点击「应用修改」再打开地址规划与代码工具。
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              ) : null}
            </>
          )
          : null}

        {!isNew && usage.length > 0
          ? (
            <div className="hmi-tagmanager__usage">
              <span>被 {usage.length} 个变量引用，不能删除：</span>
              <span className="tabular-nums">{usage.slice(0, 8).map((tag) => tag.id).join('、')}{usage.length > 8 ? '…' : ''}</span>
            </div>
          )
          : null}
        {errors.length > 0
          ? <ul className="hmi-tagmanager__error-list" role="alert">{errors.map((issue) => <li key={`${issue.field}-${issue.message}`}>{issue.message}</li>)}</ul>
          : null}
      </fieldset>
      <footer className="hmi-tagmanager__detail-foot">
        <button
          type="button"
          className="hmi-btn"
          disabled={busy}
          onClick={() => {
            if (isNew) onCancel()
            else {
              stopAdsTest(true)
              setTf6250Applied(false)
              updateForm(deviceFormFromDevice(device))
            }
          }}
        >
          {isNew ? '取消' : '重置'}
        </button>
        <button type="button" className="hmi-btn hmi-btn--primary" onClick={() => submit()} disabled={busy || adsTestLoading}>
          {isNew ? canChoose ? '跳过选变量' : '下一步：确认保存' : '应用修改'}
        </button>
      </footer>
    </aside>
  )
}

export function TagDeviceView(props: TagDeviceViewProps) {
  const selected = props.devices.find((device) => device.id === props.selectedId)
  const formKey = selected ? `${selected.id}:${canonicalJson(selected)}` : null
  const [editedFormKey, setEditedFormKey] = useState<string | null>(null)
  const [localTf6250Prefs, setLocalTf6250Prefs] = useState<Record<string, Tf6250DraftPref>>({})
  const effectiveTf6250Prefs = props.tf6250Prefs ?? localTf6250Prefs
  const setDeviceTf6250Pref = (deviceId: string, next: Tf6250DraftPref) => {
    if (props.onTf6250PrefChange) props.onTf6250PrefChange(deviceId, next)
    else setLocalTf6250Prefs((current) => ({ ...current, [deviceId]: next }))
  }
  const { data, message } = useDeviceStatus(props.statusSource)
  const statusFor = (id: string): DeviceStatusView => {
    const unsaved = props.unsavedDeviceIds.includes(id) ||
      (id === selected?.id && formKey !== null && editedFormKey === formKey)
    return { unsaved, reading: unsaved ? undefined : data?.devices.find((item) => item.deviceId === id) }
  }
  const serviceStatus = message ? <p className="hmi-tagmanager__warn" role="status">{message}</p> : null
  return (
    <div className="hmi-tagmanager__split">
      {props.mode !== 'new' && <DeviceTable
        devices={props.devices}
        tags={props.tags}
        selectedId={props.selectedId}
        onSelect={(id) => {
          if (props.busy) return
          if (id !== selected?.id) setEditedFormKey(null)
          props.onSelect(id)
        }}
        onAdd={props.onAdd}
        busy={props.busy}
        serviceStatus={serviceStatus}
        statusFor={statusFor}
      />}
      {props.mode === 'new'
        ? (
          <DeviceForm
            key="new-device"
            device={{ id: '', protocol: 'modbus-tcp', enabled: false, pollIntervalMs: 1000, modbus: { host: '', port: 502, unitId: 1 } }}
            tags={props.tags}
            devices={props.devices}
            online={props.online}
            isNew
            simulatorMode={props.statusSource.mode === 'simulator'}
            busy={props.busy}
            status={{ unsaved: true }}
            serviceStatus={serviceStatus}
            onCreate={props.onCreate}
            onApply={props.onApply}
            onDelete={props.onDelete}
            onCancel={props.onCancelCreate}
            onBack={props.onCancelCreate}
            onTestAds={props.onTestAds}
            onBrowseAds={props.onBrowseAds}
          />
        )
        : selected
          ? (
            <DeviceForm
              key={formKey}
              device={selected}
              tags={props.tags}
              devices={props.devices}
              onToggle={props.onToggle}
              onOpenFile={props.onOpenFile}
              onExport={props.onExport}
              isNew={false}
              busy={props.busy}
              status={statusFor(selected.id)}
              serviceStatus={serviceStatus}
              onEdited={(edited) => setEditedFormKey(edited ? formKey : null)}
              onCreate={props.onCreate}
              onApply={(device) => {
                setEditedFormKey(null)
                props.onApply(device)
              }}
              onDelete={props.onDelete}
              onCancel={props.onBack}
              onBack={() => {
                setEditedFormKey(null)
                props.onBack()
              }}
              onTestAds={props.onTestAds}
              onBrowseAds={props.onBrowseAds}
              onOpenModbusToolkit={props.onOpenModbusToolkit}
              initialTf6250Pref={effectiveTf6250Prefs[selected.id]}
              onTf6250PrefChange={(next) => setDeviceTf6250Pref(selected.id, next)}
            />
          )
          : (
            <aside className="hmi-tagmanager__detail hmi-tagmanager__detail--empty" aria-label="数据源属性">
              <p className="hmi-muted">从左侧数据源表选择数据源，或新增一个数据源。</p>
            </aside>
          )}
    </div>
  )
}
