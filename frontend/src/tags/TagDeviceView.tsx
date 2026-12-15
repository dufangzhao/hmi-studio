import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { IconLock, IconPlus, IconTrash } from '../app/icons'
import type { DeviceReadState, DeviceReadStatus } from '../contracts'
import type { EditableDevice, EditableTag } from './tagDraft'
import { canonicalJson, formatDeviceEndpoint, isBlankTagId, protocolLabel, tagsUsingDevice } from './tagDraft'
import type { DeviceFormState } from './tagForm'
import { deviceFormFromDevice, deviceFormWithProtocol, parseDeviceForm } from './tagForm'
import { MODBUS_BECKHOFF_HINT } from './tagType'
import { useDeviceStatus, type DeviceStatusSource } from './useDeviceStatus'

const STATE_LABELS: Record<DeviceReadState, string> = {
  simulated: '仿真',
  disabled: '已停用',
  unconfigured: '待配置',
  blocked: '目标未获允许',
  connecting: '连接中',
  connected: '正常',
  partial: '部分无效',
  stale: 'PLC 心跳停滞',
  disconnected: '已断开',
  retrying: '正在重试',
  unsupported: '协议暂不支持',
}

interface DeviceStatusView {
  reading?: DeviceReadStatus
  unsaved: boolean
}

function StatusBadge({ reading, unsaved }: DeviceStatusView) {
  const state = reading?.state
  const known = state !== undefined && Object.hasOwn(STATE_LABELS, state)
  return (
    <span className="hmi-badge hmi-badge--micro hmi-tagmanager__device-state" data-state={known ? state : 'unknown'}>
      {unsaved ? '草稿未保存' : known ? STATE_LABELS[state] : '状态未知'}
    </span>
  )
}

function DeviceStatusDetail({ reading, unsaved }: DeviceStatusView) {
  const stamp = reading?.lastSuccessMs
  return (
    <section className="hmi-tagmanager__device-read" aria-label="设备读取状态">
      <div className="hmi-tagmanager__inline">
        <strong>设备读取状态</strong>
        <StatusBadge reading={reading} unsaved={unsaved} />
      </div>
      {unsaved ? <p>设备参数有未保存的修改。保存后才可查看这份配置的状态。</p> : null}
      {reading ? (
        <>
          <p>{reading.message}</p>
          <p className="tabular-nums hmi-tagmanager__device-timing">
            <span>最近成功读取 {typeof stamp === 'number' ? new Date(stamp).toLocaleString('zh-CN', { hour12: false }) : '暂无记录'}</span>
            <span>连续失败 {reading.failureCount} 次</span>
          </p>
          {reading.issues.length > 0 ? (
            <details>
              <summary>未读取的信号及其他问题（{reading.issues.length} 项）</summary>
              <ul>
                {reading.issues.map(({ tagId, code, message }, index) =>
                  <li key={`${tagId ?? reading.deviceId}:${code}:${index}`}>{tagId ? `${tagId}：` : ''}{message}</li>)}
              </ul>
            </details>
          ) : null}
        </>
      ) : null}
    </section>
  )
}

function DeviceServiceStatus({ mode, connected, message }: {
  mode: DeviceStatusSource['mode']
  connected: boolean
  message?: string
}) {
  return (
    <div className="hmi-tagmanager__device-service">
      <span>{connected ? '浏览器已连接上位机服务' : '浏览器与上位机服务未连接'}</span>
      <span className="hmi-muted">{mode === 'live' ? '现场数据 · 只读' : '仿真模式'}</span>
      {message ? <span className="hmi-tagmanager__device-message">{message}</span> : null}
    </div>
  )
}

function Field({ label, hint, error, children }: {
  label: string
  hint?: string
  error?: string
  children: ReactNode
}) {
  return (
    <div className="hmi-form__row">
      <span className="hmi-form__label">{label}</span>
      {children}
      {error ? <span className="hmi-form__error" role="alert">{error}</span> : null}
      {!error && hint ? <span className="hmi-form__hint">{hint}</span> : null}
    </div>
  )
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
  onCreate: (device: EditableDevice) => void
  onApply: (device: EditableDevice) => void
  onDelete: () => void
  onBack: () => void
  onCancelCreate: () => void
}

function DeviceTable({
  devices, tags, selectedId, onSelect, onAdd, busy, statusFor, serviceStatus,
}: Pick<TagDeviceViewProps, 'devices' | 'tags' | 'selectedId' | 'onSelect' | 'onAdd' | 'busy'> & {
  statusFor: (id: string) => DeviceStatusView
  serviceStatus: ReactNode
}) {
  return (
    <section className="hmi-tagmanager__main" aria-label="设备表">
      <div className="hmi-tagmanager__toolbar">
        <span className="hmi-section-title">设备与通信参数</span>
        <div className="hmi-tagmanager__toolbar-actions">
          <button type="button" className="hmi-btn hmi-btn--primary" onClick={onAdd} disabled={busy}>
            <IconPlus size={13} /> 新增设备
          </button>
        </div>
      </div>
      {serviceStatus}
      <span className="hmi-muted hmi-tagmanager__device-hint">状态来自已保存的点表。选择设备查看详情。</span>
      <div className="hmi-tagmanager__table-wrap">
        <table className="hmi-tagmanager__table hmi-tagmanager__device-table">
          <thead>
            <tr>
              <th scope="col">设备编号</th>
              <th scope="col">协议</th>
              <th scope="col">启用</th>
              <th scope="col">读取状态</th>
              <th scope="col">通信参数</th>
              <th scope="col">轮询</th>
              <th scope="col">引用信号</th>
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
                  <td>{protocolLabel(device.protocol)}</td>
                  <td><span className="hmi-badge hmi-badge--micro" data-on={device.enabled}>{device.enabled ? '启用' : '停用'}</span></td>
                  <td><StatusBadge {...statusFor(device.id)} /></td>
                  <td className="hmi-tagmanager__address" title={formatDeviceEndpoint(device)}>{formatDeviceEndpoint(device)}</td>
                  <td className="tabular-nums">{device.pollIntervalMs ? `${device.pollIntervalMs} ms` : '默认'}</td>
                  <td className="tabular-nums">{count}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="hmi-tagmanager__pager">
        <span className="hmi-muted">共 {devices.length} 个设备；被信号引用的设备不能删除。</span>
      </div>
    </section>
  )
}

function DeviceForm({
  device, tags, isNew, busy, status, serviceStatus, onEdited, onCreate, onApply, onDelete, onCancel, onBack,
}: {
  device: EditableDevice
  tags: readonly EditableTag[]
  isNew: boolean
  busy: boolean
  status: DeviceStatusView
  serviceStatus: ReactNode
  onEdited?: (edited: boolean) => void
  onCreate: (device: EditableDevice) => void
  onApply: (device: EditableDevice) => void
  onDelete: () => void
  onCancel: () => void
  onBack: () => void
}) {
  const [form, setForm] = useState<DeviceFormState>(() => deviceFormFromDevice(device))
  const [errors, setErrors] = useState<ReturnType<typeof parseDeviceForm>['errors']>([])
  const usage = useMemo(() => tagsUsingDevice(tags, device.id), [tags, device.id])
  const heartbeatTags = useMemo(
    () => usage.filter((tag) => (tag.access === 'ro' || tag.access === 'rw') && !isBlankTagId(tag.id)),
    [usage],
  )
  const heartbeatTagInvalid = form.heartbeatTagId !== ''
    && !heartbeatTags.some((tag) => tag.id === form.heartbeatTagId)

  function updateForm(next: DeviceFormState): void {
    setForm(next)
    setErrors([])
    onEdited?.(canonicalJson(next) !== canonicalJson(deviceFormFromDevice(device)))
  }

  function patch<K extends keyof DeviceFormState>(key: K, value: DeviceFormState[K]): void {
    updateForm({ ...form, [key]: value })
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

  function submit(): void {
    const result = parseDeviceForm(form, isNew ? undefined : device.id)
    setErrors(result.errors)
    if (!result.device) return
    if (isNew) onCreate(result.device)
    else onApply(result.device)
  }

  const error = (field: string) => errors.find((issue) => issue.field === field)?.message

  return (
    <aside className="hmi-tagmanager__detail" aria-label={isNew ? '新增设备' : '设备属性'}>
      <header className="hmi-tagmanager__detail-head">
        <button type="button" className="hmi-btn hmi-btn--tiny hmi-tagmanager__back" onClick={onBack}>返回列表</button>
        <div className="hmi-tagmanager__detail-title">
          <span className="hmi-tagmanager__detail-name">{isNew ? '新增设备' : device.id}</span>
          <span className="hmi-tagmanager__detail-id">{isNew ? '选择协议并填写通信参数' : protocolLabel(device.protocol)}</span>
        </div>
        {!isNew
          ? (
            <button
              type="button"
              className="hmi-icon-btn"
              title={usage.length ? `被 ${usage.length} 个信号引用，不能删除` : '删除设备'}
              aria-label="删除设备"
              onClick={onDelete}
              disabled={busy || usage.length > 0}
            >
              <IconTrash size={14} />
            </button>
          )
          : null}
      </header>
      <div className="hmi-tagmanager__detail-scroll">
        <div className="hmi-tagmanager__device-service-mobile">{serviceStatus}</div>
        <DeviceStatusDetail {...status} />
        {!isNew ? (
          <div className="hmi-tagmanager__lock">
            <IconLock size={13} />
            <span>设备编号保存后不可修改；被信号引用的设备不能删除。</span>
          </div>
        ) : null}
        <div className="hmi-tagmanager__grid2">
          <Field label="设备编号" error={error('device.id')} hint="同一工程内唯一。">
            <input
              className="hmi-input hmi-input--code"
              value={form.id}
              autoFocus={isNew}
              disabled={!isNew}
              spellCheck={false}
              placeholder="例如 plc-s7-2"
              onChange={(event) => patch('id', event.target.value)}
            />
          </Field>
          <Field label="协议" hint="倍福 TwinCAT 优先选择 Modbus TCP；切换协议会清空旧协议的地址段。">
            <select
              className="hmi-input"
              value={form.protocol}
              onChange={(event) => updateForm(deviceFormWithProtocol(form, event.target.value as DeviceFormState['protocol']))}
            >
              <option value="modbus-tcp">Modbus TCP</option>
              <option value="modbus-rtu">Modbus RTU</option>
              <option value="s7">西门子 S7</option>
              <option value="simulator">模拟器</option>
            </select>
          </Field>
          <Field label="轮询周期（毫秒）" error={error('device.poll')} hint="留空使用默认值；不低于 50 ms。">
            <input className="hmi-input hmi-input--num" value={form.pollIntervalMs} onChange={(event) => patch('pollIntervalMs', event.target.value)} />
          </Field>
          <div className="hmi-tagmanager__inline">
            <label className="hmi-tagmanager__check">
              <input type="checkbox" checked={form.enabled} onChange={(event) => patch('enabled', event.target.checked)} />
              启用设备
            </label>
            <span className="hmi-muted">保存后，上位机服务才会按新配置读取。</span>
          </div>
        </div>

        {form.protocol === 'simulator'
          ? <p className="hmi-muted">模拟器使用工程内置数据，不需要主机或串口参数。</p>
          : null}

        {form.protocol === 's7'
          ? (
            <div className="hmi-tagmanager__grid2">
              <Field label="CPU / 型号" error={error('device.s7cpu')}>
                <input className="hmi-input" value={form.s7cpu} placeholder="S71500" onChange={(event) => patch('s7cpu', event.target.value)} />
              </Field>
              <Field label="PLC 地址" error={error('device.s7host')}>
                <input className="hmi-input" value={form.s7host} placeholder="192.168.1.10" onChange={(event) => patch('s7host', event.target.value)} />
              </Field>
              <Field label="机架号" error={error('device.s7rack')}>
                <input className="hmi-input hmi-input--num" value={form.s7rack} onChange={(event) => patch('s7rack', event.target.value)} />
              </Field>
              <Field label="槽号" error={error('device.s7slot')}>
                <input className="hmi-input hmi-input--num" value={form.s7slot} onChange={(event) => patch('s7slot', event.target.value)} />
              </Field>
            </div>
          )
          : null}

        {form.protocol === 'modbus-tcp'
          ? (
            <div className="hmi-tagmanager__grid2">
              <Field label="主机地址" error={error('device.modbusHost')}>
                <input className="hmi-input" value={form.modbusHost} placeholder="192.168.1.20" onChange={(event) => patch('modbusHost', event.target.value)} />
              </Field>
              <Field label="端口" error={error('device.modbusPort')}>
                <input className="hmi-input hmi-input--num" value={form.modbusPort} onChange={(event) => patch('modbusPort', event.target.value)} />
              </Field>
              <Field label="站号（Unit ID）" error={error('device.modbusUnitId')}>
                <input className="hmi-input hmi-input--num" value={form.modbusUnitId} onChange={(event) => patch('modbusUnitId', event.target.value)} />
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
                <input className="hmi-input hmi-input--num" value={form.modbusUnitId} onChange={(event) => patch('modbusUnitId', event.target.value)} />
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

        {form.protocol === 'modbus-tcp' || form.protocol === 'modbus-rtu'
          ? (
            <section className="hmi-tagmanager__section hmi-tagmanager__heartbeat" aria-label="PLC 心跳防停机监视">
              <div className="hmi-tagmanager__section-head">
                <strong>PLC 心跳防停机监视（可选）</strong>
              </div>
              <div className="hmi-tagmanager__grid2">
                <Field label="PLC 心跳信号" error={error('device.heartbeatTagId')} hint="只列出本设备下具备读权限（只读/读写）的信号。">
                  <select
                    className="hmi-input"
                    aria-label="PLC 心跳信号"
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
                <Field label="心跳超时（毫秒）" error={error('device.heartbeatTimeoutMs')} hint="整数 500–300000，推荐 3000。">
                  <input
                    className="hmi-input hmi-input--num"
                    aria-label="心跳超时（毫秒）"
                    value={form.heartbeatTimeoutMs}
                    placeholder="3000"
                    onChange={(event) => patch('heartbeatTimeoutMs', event.target.value)}
                  />
                </Field>
              </div>
              <p className="hmi-form__hint">当连接正常但 PLC 心跳信号超过设定时间不变时自动判定数据失效。未指定心跳信号即不启用。</p>
              {heartbeatTags.length === 0
                ? <p className="hmi-form__hint">当前设备还没有具备读权限的信号，请先在信号页建立信号后再配置心跳。</p>
                : null}
              {heartbeatTagInvalid
                ? <p className="hmi-form__hint hmi-tagmanager__warn">当前心跳信号不在本设备的可读信号中，请重新选择或改为“不启用”。</p>
                : null}
            </section>
          )
          : null}

        {!isNew && usage.length > 0
          ? (
            <div className="hmi-tagmanager__usage">
              <span>被 {usage.length} 个信号引用，不能删除：</span>
              <span className="tabular-nums">{usage.slice(0, 8).map((tag) => tag.id).join('、')}{usage.length > 8 ? '…' : ''}</span>
            </div>
          )
          : null}
        {form.protocol === 'modbus-tcp' ? <p className="hmi-form__hint">{MODBUS_BECKHOFF_HINT}</p> : null}
        {errors.length > 0
          ? <ul className="hmi-tagmanager__error-list" role="alert">{errors.map((issue) => <li key={`${issue.field}-${issue.message}`}>{issue.message}</li>)}</ul>
          : null}
      </div>
      <footer className="hmi-tagmanager__detail-foot">
        <button
          type="button"
          className="hmi-btn"
          onClick={() => {
            if (isNew) onCancel()
            else updateForm(deviceFormFromDevice(device))
          }}
        >
          {isNew ? '取消' : '重置'}
        </button>
        <button type="button" className="hmi-btn hmi-btn--primary" onClick={submit} disabled={busy}>
          {isNew ? '创建设备' : '应用修改'}
        </button>
      </footer>
    </aside>
  )
}

export function TagDeviceView(props: TagDeviceViewProps) {
  const selected = props.devices.find((device) => device.id === props.selectedId)
  const formKey = selected ? `${selected.id}:${canonicalJson(selected)}` : null
  const [editedFormKey, setEditedFormKey] = useState<string | null>(null)
  const { data, connected, message } = useDeviceStatus(props.statusSource)
  const statusFor = (id: string): DeviceStatusView => {
    const unsaved = props.unsavedDeviceIds.includes(id) ||
      (id === selected?.id && formKey !== null && editedFormKey === formKey)
    return { unsaved, reading: unsaved ? undefined : data?.devices.find((item) => item.deviceId === id) }
  }
  const serviceStatus = <DeviceServiceStatus mode={props.statusSource.mode} connected={connected} message={message} />
  return (
    <div className="hmi-tagmanager__split">
      <DeviceTable
        devices={props.devices}
        tags={props.tags}
        selectedId={props.selectedId}
        onSelect={(id) => {
          if (id !== selected?.id) setEditedFormKey(null)
          props.onSelect(id)
        }}
        onAdd={props.onAdd}
        busy={props.busy}
        serviceStatus={serviceStatus}
        statusFor={statusFor}
      />
      {props.mode === 'new'
        ? (
          <DeviceForm
            key="new-device"
            device={{ id: '', protocol: 'modbus-tcp', enabled: false, pollIntervalMs: 1000, modbus: { host: '', port: 502, unitId: 1 } }}
            tags={props.tags}
            isNew
            busy={props.busy}
            status={{ unsaved: true }}
            serviceStatus={serviceStatus}
            onCreate={props.onCreate}
            onApply={props.onApply}
            onDelete={props.onDelete}
            onCancel={props.onCancelCreate}
            onBack={props.onCancelCreate}
          />
        )
        : selected
          ? (
            <DeviceForm
              key={formKey}
              device={selected}
              tags={props.tags}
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
            />
          )
          : (
            <aside className="hmi-tagmanager__detail hmi-tagmanager__detail--empty" aria-label="设备属性">
              <p className="hmi-muted">从左侧设备表选择设备，或新增一个设备。</p>
            </aside>
          )}
    </div>
  )
}
