import { useMemo, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import type { TagDataType, TagQuality, TagRuntimeValue } from '../contracts'
import { IconClose, IconEdit, IconLock, IconRefs, IconTrash } from '../app/icons'
import { formatTagValue, isQualityReliable } from '../core/quality'
import {
  classifyS7Address, formatModbusOffset, MODBUS_AREA_HEX_HINT, MODBUS_AREA_LABELS, MODBUS_AREA_RELATION_HINTS,
  MODBUS_AREAS, MODBUS_BYTE_ORDERS, MODBUS_WRITE_FUNCS, modbusNumberingHint, offsetToReference,
  parseModbusOffset, S7_ADDRESS_EXAMPLES,
} from './tagAddress'
import type { EditableDevice, EditableTag, ModbusArea, ModbusByteOrder, ModbusRawType, ModbusWriteFunc, TagPatch } from './tagDraft'
import { applyTagPatch, copyTag, createTag, suggestCopyId } from './tagDraft'
import {
  describeModbusOverlap, findModbusOverlaps, isBitArea, isRegisterArea, MODBUS_RAW_TYPES,
  modbusOccupancy, rawTypeHint, rawTypeLabel,
} from './modbusMapping'
import type { FormIssue, TagFormState } from './tagForm'
import { formHasChanges, patchFromForm, tagFormFromTag } from './tagForm'
import { MODBUS_BECKHOFF_HINT, tagTypeHint, tagTypeInfo, tagTypeLabel, VISIBLE_TAG_TYPES } from './tagType'
import type { TagUsageReference } from './tagRefs'
import { describeReferenceSource, referencesByScreen } from './tagRefs'

const QUALITY_LABEL: Record<string, string> = {
  good: '正常', simulated: '仿真', uncertain: '不确定', bad: '故障',
}

function Field({ label, hint, error, children, wide }: {
  label: string
  hint?: string
  error?: string
  children: ReactNode
  wide?: boolean
}) {
  return (
    <div className="hmi-form__row" data-wide={wide ? 'true' : undefined}>
      <span className="hmi-form__label">{label}</span>
      {children}
      {error ? <span className="hmi-form__error" role="alert">{error}</span> : null}
      {!error && hint ? <span className="hmi-form__hint">{hint}</span> : null}
    </div>
  )
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="hmi-tagmanager__section">
      <header className="hmi-tagmanager__section-head">
        <h3 className="hmi-section-title">{title}</h3>
        {hint ? <span className="hmi-muted">{hint}</span> : null}
      </header>
      {children}
    </section>
  )
}

function fieldError(errors: readonly FormIssue[], field: string): string | undefined {
  return errors.find((issue) => issue.field === field)?.message
}

export interface TagSignalDetailProps {
  tag: EditableTag
  tags: readonly EditableTag[]
  devices: readonly EditableDevice[]
  values: Readonly<Record<string, TagRuntimeValue>>
  refs: readonly TagUsageReference[]
  refsLoading: boolean
  refsError: string | null
  busy: boolean
  onRetryRefs: () => void
  onApply: (patch: TagPatch) => void
  onCopy: () => void
  onDelete: () => void
  onBack: () => void
}

export function TagSignalDetail({
  tag, tags, devices, values, refs, refsLoading, refsError, busy,
  onRetryRefs, onApply, onCopy, onDelete, onBack,
}: TagSignalDetailProps) {
  const [form, setForm] = useState<TagFormState>(() => tagFormFromTag(tag))
  const [errors, setErrors] = useState<FormIssue[]>([])
  const [warnings, setWarnings] = useState<string[]>([])

  const device = devices.find((item) => item.id === form.deviceId)
  const preview = useMemo(() => patchFromForm(form, tag, device), [form, tag, device])
  const dirty = useMemo(() => formHasChanges(form, tag, device), [form, tag, device])
  const previewTag = useMemo(() => applyTagPatch(tag, preview.patch), [tag, preview.patch])
  const occupancy = previewTag.address?.modbus
    ? modbusOccupancy(previewTag.address.modbus, previewTag.dataType, device)
    : null
  const overlapWarnings = useMemo(() => {
    if (!previewTag.address?.modbus) return []
    const hypothetical = tags.map((item) => item.id === tag.id ? previewTag : item)
    return findModbusOverlaps(hypothetical, devices)
      .filter((item) => item.firstId === tag.id || item.secondId === tag.id)
      .map((item) => describeModbusOverlap(item))
  }, [tags, devices, tag.id, previewTag])
  const shownWarnings = useMemo(
    () => Array.from(new Set([...preview.warnings, ...warnings, ...overlapWarnings])),
    [preview.warnings, warnings, overlapWarnings],
  )
  const runtime = values[tag.id]
  const reliable = runtime ? isQualityReliable(runtime.quality) : false
  const s7Check = form.s7.trim() ? classifyS7Address(form.s7) : null
  const offsetParse = parseModbusOffset(form.modbusOffset)
  const offset = offsetParse.value
  const numberingHint = form.modbusArea ? modbusNumberingHint(form.modbusArea, offset, offsetParse.source) : null
  const refGroups = referencesByScreen(refs)
  const registerArea = form.modbusArea ? isRegisterArea(form.modbusArea) : false
  const bitArea = form.modbusArea ? isBitArea(form.modbusArea) : false
  const rawTypeError = fieldError(preview.errors, 'modbusRawType')

  function patchField<K extends keyof TagFormState>(key: K, value: TagFormState[K]): void {
    setForm((current) => ({ ...current, [key]: value }))
    setErrors([])
    setWarnings([])
  }

  function apply(): void {
    const result = patchFromForm(form, tag, device)
    setErrors(result.errors)
    setWarnings(result.warnings)
    if (result.errors.length > 0) return
    if (Object.keys(result.patch).length === 0) return
    onApply(result.patch)
  }

  function onFormKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault()
      if (!busy) apply()
    }
  }

  return (
    <aside className="hmi-tagmanager__detail" aria-label="信号属性" onKeyDown={onFormKeyDown}>
      <header className="hmi-tagmanager__detail-head">
        <button type="button" className="hmi-btn hmi-btn--tiny hmi-tagmanager__back" onClick={onBack}>
          返回列表
        </button>
        <div className="hmi-tagmanager__detail-title">
          <span className="hmi-tagmanager__detail-name">{tag.name}</span>
          <span className="hmi-tagmanager__detail-id tabular-nums">{tag.id}</span>
        </div>
        <button type="button" className="hmi-icon-btn" title="复制信号" aria-label="复制信号" onClick={onCopy} disabled={busy}>
          <IconEdit size={14} />
        </button>
        <button type="button" className="hmi-icon-btn" title="删除信号" aria-label="删除信号" onClick={onDelete} disabled={busy}>
          <IconTrash size={14} />
        </button>
      </header>

      <div className="hmi-tagmanager__detail-scroll">
        <div className="hmi-tagmanager__lock">
          <IconLock size={13} />
          <span>编号保存后不可修改；需要换编号请复制成新信号。</span>
        </div>

        <section className="hmi-tagmanager__live" aria-label="实时读数（只读）">
          <div>
            <span className="hmi-muted">当前读数（只读）</span>
            <strong className="hmi-tagmanager__live-value tabular-nums" data-quality={runtime?.quality ?? 'none'}>
              {runtime ? formatTagValue(runtime, { unit: tag.unit, format: tag.format }) : '无实时值'}
            </strong>
          </div>
          <div className="hmi-tagmanager__live-meta">
            <span data-quality={runtime?.quality ?? 'none'}>
              {runtime ? QUALITY_LABEL[runtime.quality] ?? runtime.quality : '—'}
              {runtime && !reliable ? ' · 不可信' : ''}
            </span>
            <span className="tabular-nums">{runtime ? new Date(runtime.tsMs).toLocaleTimeString('zh-CN') : '未收到推送'}</span>
          </div>
          <p className="hmi-form__hint">实时值只用于查看，不写入点表草稿，也不触发设备通信。</p>
        </section>

        <Section title="基础信息" hint="名称、分组、类型与权限">
          <Field label="信号名称" error={fieldError(preview.errors, 'name')}>
            <input className="hmi-input" value={form.name} onChange={(event) => patchField('name', event.target.value)} />
          </Field>
          <div className="hmi-tagmanager__grid2">
            <Field label="分组">
              <input className="hmi-input" value={form.group} placeholder="例如 HV/T02" onChange={(event) => patchField('group', event.target.value)} />
            </Field>
            <Field label="设备" error={fieldError(preview.errors, 'deviceId')}>
              <select className="hmi-input" value={form.deviceId} onChange={(event) => patchField('deviceId', event.target.value)}>
                {form.deviceId && !devices.some((item) => item.id === form.deviceId)
                  ? <option value={form.deviceId}>{form.deviceId}（不存在）</option>
                  : null}
                {devices.map((item) => <option key={item.id} value={item.id}>{item.id}</option>)}
              </select>
            </Field>
            <Field
              label="画面数据类型"
              error={fieldError(preview.errors, 'dataType')}
              hint={`${tagTypeHint(form.dataType)} 这是画面显示类型，不是寄存器里的类型。`}
            >
              <select
                className="hmi-input"
                title="float = TwinCAT REAL，double = LREAL，int16 = INT，int32 = DINT"
                value={form.dataType}
                onChange={(event) => patchField('dataType', event.target.value as TagDataType)}
              >
                {VISIBLE_TAG_TYPES.map((type) => (
                  <option key={type} value={type} title={tagTypeHint(type)}>{tagTypeLabel(type)}</option>
                ))}
              </select>
            </Field>
            <Field label="读写权限" error={fieldError(preview.errors, 'access')}>
              <select className="hmi-input" value={form.access} onChange={(event) => patchField('access', event.target.value as TagFormState['access'])}>
                <option value="ro">只读（HMI 只能看）</option>
                <option value="rw">读写（允许下发）</option>
                <option value="wo">只写（不显示读数）</option>
              </select>
            </Field>
            <Field label="单位" hint="只用于显示，不参与数值换算；换算用比例/偏置。">
              <input className="hmi-input" value={form.unit} placeholder="例如 ℃、kV" onChange={(event) => patchField('unit', event.target.value)} />
            </Field>
            <Field label="显示格式" hint="例如 0.0 表示保留一位小数">
              <input className="hmi-input" value={form.format} placeholder="0.0" onChange={(event) => patchField('format', event.target.value)} />
            </Field>
            <Field label="初始质量">
              <select
                className="hmi-input"
                value={form.initialQuality}
                onChange={(event) => patchField('initialQuality', event.target.value as '' | TagQuality)}
              >
                <option value="">未设置（正常）</option>
                <option value="good">正常</option>
                <option value="bad">故障</option>
                <option value="uncertain">不确定</option>
                <option value="simulated">仿真</option>
              </select>
            </Field>
          </div>
          <Field label="初始值" error={fieldError(preview.errors, 'initialValue')} hint="与实时值分开保存；清除后为空，0 和 false 都是有效初始值。">
            <div className="hmi-tagmanager__inline">
              {form.dataType === 'bool'
                ? (
                  <select
                    className="hmi-input"
                    value={form.initialValueCleared ? '' : form.initialValue}
                    onChange={(event) => {
                      setForm((current) => ({ ...current, initialValue: event.target.value, initialValueCleared: false }))
                      setErrors([])
                    }}
                  >
                    <option value="">未设置</option>
                    <option value="true">合（true）</option>
                    <option value="false">分（false）</option>
                  </select>
                )
                : (
                  <input
                    className="hmi-input hmi-input--num"
                    value={form.initialValue}
                    placeholder={form.dataType === 'string' ? '文本初始值' : '留空表示未设置'}
                    onChange={(event) => {
                      setForm((current) => ({ ...current, initialValue: event.target.value, initialValueCleared: false }))
                      setErrors([])
                    }}
                  />
                )}
              <button
                type="button"
                className="hmi-btn hmi-btn--tiny"
                onClick={() => {
                  setForm((current) => ({ ...current, initialValue: '', initialValueCleared: true }))
                  setErrors([])
                }}
              >
                清除
              </button>
            </div>
          </Field>
        </Section>

        <Section title="通信地址" hint="Modbus TCP 优先；只改点表配置，不会连接现场设备">
          <p className="hmi-form__hint">{MODBUS_BECKHOFF_HINT}</p>
          <Field label="Modbus 区域" hint="留空表示不配置 Modbus 地址；原 S7 地址会保留。">
            <select
              className="hmi-input"
              value={form.modbusArea}
              onChange={(event) => patchField('modbusArea', event.target.value as '' | ModbusArea)}
            >
              <option value="">未配置 Modbus</option>
              {MODBUS_AREAS.map((area) => <option key={area} value={area}>{MODBUS_AREA_LABELS[area]}</option>)}
            </select>
          </Field>
          {form.modbusArea
            ? (
              <>
                <p className="hmi-form__hint">{MODBUS_AREA_RELATION_HINTS[form.modbusArea]}</p>
                <p className="hmi-form__hint hmi-tagmanager__hex-hint">{MODBUS_AREA_HEX_HINT}</p>
                <div className="hmi-tagmanager__grid2">
                  <Field
                    label="偏移（从 0 起）"
                    error={fieldError(preview.errors, 'modbusOffset')}
                    hint={offset !== null
                      ? `将保存为十进制 ${formatModbusOffset(offset)}${offsetParse.source === 'hex' ? '（十六进制按零基解析）' : ''}${occupancy ? `；占用 ${occupancy.rangeText}` : ''}`
                      : '支持十进制 32768 或 0x8000 / 16#8000'}
                  >
                    <input
                      className="hmi-input hmi-input--num"
                      value={form.modbusOffset}
                      placeholder="0 或 0x8000"
                      spellCheck={false}
                      onChange={(event) => patchField('modbusOffset', event.target.value)}
                    />
                  </Field>
                  {registerArea
                    ? (
                      <Field
                        label="寄存器原始类型"
                        error={fieldError(preview.errors, 'modbusRawType')}
                        hint="按设备实际存储的类型选择。右侧为 TwinCAT 类型名。"
                      >
                        <select
                          className="hmi-input"
                          value={form.modbusRawType}
                          onChange={(event) => patchField('modbusRawType', event.target.value as '' | ModbusRawType)}
                        >
                          <option value="">随信号类型</option>
                          {MODBUS_RAW_TYPES.map((type) => (
                            <option key={type} value={type} title={rawTypeHint(type)}>
                              {rawTypeLabel(type)} · {tagTypeInfo(type).tcType}
                            </option>
                          ))}
                        </select>
                      </Field>
                    )
                    : null}
                  <Field
                    label="字节序"
                    hint={occupancy && !occupancy.reservation && occupancy.width === 2
                      ? '占两个寄存器，必须按设备映射表确认；留空不会被当作 ABCD。'
                      : occupancy && !occupancy.reservation && occupancy.width === 1 ? '单字值不需要高低字顺序。' : undefined}
                  >
                    <select
                      className="hmi-input"
                      value={form.modbusByteOrder}
                      onChange={(event) => patchField('modbusByteOrder', event.target.value as '' | ModbusByteOrder)}
                    >
                      <option value="">未设置</option>
                      {MODBUS_BYTE_ORDERS.map((order) => <option key={order} value={order}>{order}</option>)}
                    </select>
                  </Field>
                  <Field label="比例" error={fieldError(preview.errors, 'modbusScale')} hint="原始值 × 比例 + 偏置；624 × 0.1 = 62.4。">
                    <input
                      className="hmi-input hmi-input--num"
                      value={form.modbusScale}
                      placeholder="1"
                      onChange={(event) => patchField('modbusScale', event.target.value)}
                    />
                  </Field>
                  <Field label="偏置" error={fieldError(preview.errors, 'modbusBias')}>
                    <input
                      className="hmi-input hmi-input--num"
                      value={form.modbusBias}
                      placeholder="0"
                      onChange={(event) => patchField('modbusBias', event.target.value)}
                    />
                  </Field>
                  <Field label="写入功能码">
                    <select
                      className="hmi-input"
                      value={form.modbusWriteFunc}
                      onChange={(event) => patchField('modbusWriteFunc', event.target.value as '' | ModbusWriteFunc)}
                    >
                      <option value="">未设置</option>
                      {MODBUS_WRITE_FUNCS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                    </select>
                  </Field>
                </div>
                {bitArea
                  ? (
                    <>
                      <p className="hmi-form__hint">
                        数字量区只接受 bool，按位读取；不配置寄存器原始类型，比例按 1、偏置按 0。
                        需要缩放或 16/32 位数值时请改用寄存器区。
                      </p>
                      {form.modbusRawType
                        ? (
                          <div className="hmi-tagmanager__inline">
                            <span className="hmi-form__error" role="alert">
                              {rawTypeError ?? '数字量区不能设置寄存器原始类型。'}
                            </span>
                            <button
                              type="button"
                              className="hmi-btn hmi-btn--tiny"
                              onClick={() => patchField('modbusRawType', '')}
                            >
                              清除寄存器原始类型
                            </button>
                          </div>
                        )
                        : null}
                    </>
                  )
                  : null}
                {registerArea
                  ? (
                    <>
                      <p className="hmi-form__hint">
                        设备发送整数 624 时，选 uint16，比例填 0.1。设备直接发送 62.4 时，选 float，比例填 1。
                        两种情况都显示 62.4。修改单位不会换算数值。
                      </p>
                      {occupancy?.reservation
                        ? (
                          <p className="hmi-form__hint">
                            未设置寄存器原始类型。这个预留地址仅确定了起点，采集前请核对占用的寄存器数量。
                          </p>
                        )
                        : null}
                    </>
                  )
                  : null}
                {numberingHint ? <p className="hmi-form__hint hmi-tagmanager__warn">{numberingHint}</p> : null}
                {offset !== null
                  ? <p className="hmi-form__hint">参考编号对照（仅当手册使用 3xxxx/4xxxx 规则）：{offsetToReference(form.modbusArea, offset)}。仅作核对，不会自动改写地址。</p>
                  : null}
                <p className="hmi-form__hint">
                  系统按从 0 起的偏移保存；40001→0 之类的换算只在明确采用该手册规则时由你确认。
                  多字值未填字节序时只提示核对，不会自动补 ABCD。
                </p>
              </>
            )
            : null}

          <details className="hmi-tagmanager__examples">
            <summary>S7 地址（非倍福首选路径）</summary>
            <Field label="S7 地址" error={fieldError(preview.errors, 's7')} hint="例：DB2.DBX0.0、DB1.DBW6。符号寻址需自行核实。">
              <input
                className="hmi-input hmi-input--code"
                value={form.s7}
                spellCheck={false}
                placeholder="DB2.DBX0.0"
                onChange={(event) => patchField('s7', event.target.value)}
              />
              {s7Check && s7Check.kind !== 'empty'
                ? <span className={s7Check.kind === 'invalid' ? 'hmi-form__error' : 'hmi-form__hint'}>{s7Check.message || '格式可识别。'}</span>
                : null}
            </Field>
            <ul className="hmi-tagmanager__example-list">
              {S7_ADDRESS_EXAMPLES.map((item) => (
                <li key={item.spec}><code>{item.spec}</code> · {item.label}：{item.note}</li>
              ))}
            </ul>
          </details>
        </Section>

        <Section title="阈值与报警" hint="按信号类型显示可用项">
          {!form.alarmConfigured
            ? (
              <button type="button" className="hmi-btn" onClick={() => patchField('alarmConfigured', true)}>
                添加报警配置
              </button>
            )
            : (
              <>
                <div className="hmi-tagmanager__inline">
                  <label className="hmi-tagmanager__check">
                    <input
                      type="checkbox"
                      checked={form.alarmEnabled}
                      onChange={(event) => patchField('alarmEnabled', event.target.checked)}
                    />
                    启用报警
                  </label>
                  <button
                    type="button"
                    className="hmi-btn hmi-btn--tiny hmi-btn--danger-outline"
                    onClick={() => patchField('alarmConfigured', false)}
                  >
                    移除报警配置
                  </button>
                </div>
                {form.dataType === 'bool'
                  ? (
                    <Field label="动作值" hint="开关量报警在指定状态时触发；未设置表示不按状态触发。">
                      <select
                        className="hmi-input"
                        value={form.alarmOnState}
                        onChange={(event) => patchField('alarmOnState', event.target.value as TagFormState['alarmOnState'])}
                      >
                        <option value="">未设置</option>
                        <option value="true">合 / 1 时报警</option>
                        <option value="false">分 / 0 时报警</option>
                      </select>
                    </Field>
                  )
                  : form.dataType === 'string'
                    ? <p className="hmi-muted">字符串信号没有数值阈值，报警只作为状态记录。</p>
                    : (
                      <div className="hmi-tagmanager__grid2">
                        <Field label="高高限 HH" error={fieldError(preview.errors, 'alarm.hh')}>
                          <input className="hmi-input hmi-input--num" value={form.alarmHh} onChange={(event) => patchField('alarmHh', event.target.value)} />
                        </Field>
                        <Field label="高限 H" error={fieldError(preview.errors, 'alarm.h')}>
                          <input className="hmi-input hmi-input--num" value={form.alarmH} onChange={(event) => patchField('alarmH', event.target.value)} />
                        </Field>
                        <Field label="低限 L" error={fieldError(preview.errors, 'alarm.l')}>
                          <input className="hmi-input hmi-input--num" value={form.alarmL} onChange={(event) => patchField('alarmL', event.target.value)} />
                        </Field>
                        <Field label="低低限 LL" error={fieldError(preview.errors, 'alarm.ll')}>
                          <input className="hmi-input hmi-input--num" value={form.alarmLl} onChange={(event) => patchField('alarmLl', event.target.value)} />
                        </Field>
                      </div>
                    )}
                <div className="hmi-tagmanager__grid2">
                  <Field label="死区" error={fieldError(preview.errors, 'alarm.deadband')}>
                    <input className="hmi-input hmi-input--num" value={form.alarmDeadband} onChange={(event) => patchField('alarmDeadband', event.target.value)} />
                  </Field>
                  <Field label="延时（秒）" error={fieldError(preview.errors, 'alarm.delaySec')}>
                    <input className="hmi-input hmi-input--num" value={form.alarmDelaySec} onChange={(event) => patchField('alarmDelaySec', event.target.value)} />
                  </Field>
                  <Field label="优先级">
                    <select
                      className="hmi-input"
                      value={form.alarmPriority}
                      onChange={(event) => patchField('alarmPriority', event.target.value as TagFormState['alarmPriority'])}
                    >
                      <option value="">未设置</option>
                      <option value="low">低</option>
                      <option value="medium">中</option>
                      <option value="high">高</option>
                      <option value="critical">紧急</option>
                    </select>
                  </Field>
                  <Field label="声音">
                    <input className="hmi-input" value={form.alarmSound} placeholder="例如 bell" onChange={(event) => patchField('alarmSound', event.target.value)} />
                  </Field>
                </div>
              </>
            )}
        </Section>

        <Section title="历史记录" hint="只影响后续采样，不删除已有历史">
          {!form.historyConfigured
            ? (
              <button type="button" className="hmi-btn" onClick={() => patchField('historyConfigured', true)}>
                添加历史配置
              </button>
            )
            : (
              <>
                <div className="hmi-tagmanager__inline">
                  <label className="hmi-tagmanager__check">
                    <input
                      type="checkbox"
                      checked={form.historyEnabled}
                      onChange={(event) => patchField('historyEnabled', event.target.checked)}
                    />
                    启用历史记录
                  </label>
                  <button
                    type="button"
                    className="hmi-btn hmi-btn--tiny hmi-btn--danger-outline"
                    onClick={() => patchField('historyConfigured', false)}
                  >
                    移除历史配置
                  </button>
                </div>
                <div className="hmi-tagmanager__grid2">
                  <Field label="记录方式">
                    <select
                      className="hmi-input"
                      value={form.historyMode}
                      onChange={(event) => patchField('historyMode', event.target.value as 'cov' | 'interval')}
                    >
                      <option value="cov">按变化记录</option>
                      <option value="interval">按固定周期</option>
                    </select>
                  </Field>
                  <Field label="采样周期（秒）" error={fieldError(preview.errors, 'history.interval')}>
                    <input
                      className="hmi-input hmi-input--num"
                      value={form.historyIntervalSec}
                      placeholder={form.historyMode === 'cov' ? '可选' : '必填'}
                      onChange={(event) => patchField('historyIntervalSec', event.target.value)}
                    />
                  </Field>
                  <Field label="死区" error={fieldError(preview.errors, 'history.deadband')}>
                    <input className="hmi-input hmi-input--num" value={form.historyDeadband} onChange={(event) => patchField('historyDeadband', event.target.value)} />
                  </Field>
                  <Field label="保留天数" error={fieldError(preview.errors, 'history.retention')}>
                    <input className="hmi-input hmi-input--num" value={form.historyRetentionDays} onChange={(event) => patchField('historyRetentionDays', event.target.value)} />
                  </Field>
                </div>
              </>
            )}
        </Section>

        <Section title="使用位置" hint="保存前核对画面绑定">
          {refsLoading ? <p className="hmi-muted">正在读取画面引用…</p> : null}
          {refsError
            ? (
              <div className="hmi-tagmanager__inline">
                <span className="hmi-form__error" role="alert">{refsError}</span>
                <button type="button" className="hmi-btn hmi-btn--tiny" onClick={onRetryRefs}>重试</button>
              </div>
            )
            : null}
          {!refsLoading && !refsError && refs.length === 0
            ? <p className="hmi-muted">暂无画面引用；删除前仍会再次核对。</p>
            : null}
          {refGroups.map((group) => (
            <div key={group.screenId} className="hmi-tagmanager__ref-group">
              <div className="hmi-tagmanager__ref-head">
                <IconRefs size={13} />
                <strong>{group.screenTitle}</strong>
                <span className="hmi-muted tabular-nums">{group.items.length} 处</span>
              </div>
              <ul className="hmi-tagmanager__ref-list">
                {group.items.map((ref) => (
                  <li key={`${ref.screenId}-${ref.nodeId}-${ref.slotKey}`}>
                    <span className="tabular-nums">{ref.nodeId}</span>
                    <span className="hmi-muted">{ref.widgetId} · {ref.label} · {ref.slotKey}</span>
                    <span className="hmi-tagmanager__ref-source" data-source={ref.source}>{describeReferenceSource(ref.source)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </Section>

        {shownWarnings.length > 0
          ? <ul className="hmi-tagmanager__warn-list" role="status">{shownWarnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
          : null}
        {errors.length > 0
          ? <ul className="hmi-tagmanager__error-list" role="alert">{errors.map((issue) => <li key={`${issue.field}-${issue.message}`}>{issue.message}</li>)}</ul>
          : null}
      </div>

      <footer className="hmi-tagmanager__detail-foot">
        <span className="hmi-muted">{dirty ? '有未应用的修改' : '未修改'} · Ctrl+Enter 应用</span>
        <button
          type="button"
          className="hmi-btn"
          disabled={!dirty || busy}
          onClick={() => {
            setForm(tagFormFromTag(tag))
            setErrors([])
            setWarnings([])
          }}
        >
          重置
        </button>
        <button
          type="button"
          className="hmi-btn hmi-btn--primary"
          disabled={!dirty || busy}
          onClick={apply}
        >
          应用修改
        </button>
      </footer>
    </aside>
  )
}

export interface TagCreateFormProps {
  mode: 'new' | 'copy'
  source?: EditableTag
  devices: readonly EditableDevice[]
  existingIds: readonly string[]
  defaultDeviceId: string
  busy: boolean
  onCancel: () => void
  onCreate: (tag: EditableTag) => void
  onBack: () => void
}

export function TagCreateForm({ mode, source, devices, existingIds, defaultDeviceId, busy, onCancel, onCreate, onBack }: TagCreateFormProps) {
  const [id, setId] = useState(() => source ? suggestCopyId(existingIds.map((item) => ({ id: item })), source.id) : '')
  const [name, setName] = useState(source ? `${source.name}（副本）` : '')
  const [deviceId, setDeviceId] = useState(source?.deviceId ?? defaultDeviceId)
  const [dataType, setDataType] = useState<TagDataType>(source?.dataType ?? 'bool')
  const [access, setAccess] = useState<TagFormState['access']>(source?.access ?? 'ro')
  const [error, setError] = useState<string | null>(null)

  function submit(): void {
    const trimmed = id.trim()
    if (!trimmed) {
      setError('请填写唯一编号。')
      return
    }
    if (trimmed !== id) {
      setError('编号不能包含首尾空格。')
      return
    }
    if (existingIds.includes(trimmed)) {
      setError(`编号 ${trimmed} 已存在，请换一个。`)
      return
    }
    if (!deviceId) {
      setError('请先选择设备。')
      return
    }
    if (mode === 'copy' && source) {
      const copy = copyTag(source, trimmed)
      onCreate({ ...copy, name: name.trim() || copy.name, deviceId, dataType, access })
      return
    }
    onCreate(createTag({ id: trimmed, name: name.trim() || '新信号', deviceId, dataType, access }))
  }

  return (
    <aside className="hmi-tagmanager__detail" aria-label={mode === 'copy' ? '复制信号' : '新增信号'}>
      <header className="hmi-tagmanager__detail-head">
        <button type="button" className="hmi-btn hmi-btn--tiny hmi-tagmanager__back" onClick={onBack}>返回列表</button>
        <div className="hmi-tagmanager__detail-title">
          <span className="hmi-tagmanager__detail-name">{mode === 'copy' ? '复制信号' : '新增信号'}</span>
          <span className="hmi-tagmanager__detail-id">先确认唯一编号</span>
        </div>
        <button type="button" className="hmi-icon-btn" aria-label="取消" onClick={onCancel}><IconClose size={14} /></button>
      </header>
      <div className="hmi-tagmanager__detail-scroll">
        <p className="hmi-form__hint">
          {mode === 'copy'
            ? '复制会保留地址、报警、历史和初始值等配置，只要求新的唯一编号。名称可继续修改。'
            : '新信号默认不授予写权限；地址可稍后在属性区配置。'}
        </p>
        <div className="hmi-tagmanager__grid2">
          <Field label="信号编号" error={error ?? undefined} hint="保存后不可修改；区分大小写。">
            <input
              className="hmi-input hmi-input--code"
              value={id}
              autoFocus
              spellCheck={false}
              placeholder="例如 T02.Temp3"
              onChange={(event) => {
                setId(event.target.value)
                setError(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  submit()
                }
              }}
            />
          </Field>
          <Field label="信号名称">
            <input className="hmi-input" value={name} placeholder="例如 T02 上层油温" onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field label="设备">
            <select className="hmi-input" value={deviceId} onChange={(event) => setDeviceId(event.target.value)}>
              {deviceId && !devices.some((item) => item.id === deviceId)
                ? <option value={deviceId}>{deviceId}（不存在）</option>
                : null}
              {devices.map((item) => <option key={item.id} value={item.id}>{item.id}</option>)}
            </select>
          </Field>
          <Field label="画面数据类型" hint={tagTypeHint(dataType)}>
            <select
              className="hmi-input"
              title="float = TwinCAT REAL，double = LREAL，int16 = INT，int32 = DINT"
              value={dataType}
              onChange={(event) => setDataType(event.target.value as TagDataType)}
            >
              {VISIBLE_TAG_TYPES.map((type) => (
                <option key={type} value={type} title={tagTypeHint(type)}>{tagTypeLabel(type)}</option>
              ))}
            </select>
          </Field>
          <Field label="读写权限" hint="新增不默认授予写权限。">
            <select className="hmi-input" value={access} onChange={(event) => setAccess(event.target.value as TagFormState['access'])}>
              <option value="ro">只读</option>
              <option value="rw">读写</option>
              <option value="wo">只写</option>
            </select>
          </Field>
        </div>
        {devices.length === 0 ? <p className="hmi-form__error">还没有设备，请先到“设备”页建立设备。</p> : null}
      </div>
      <footer className="hmi-tagmanager__detail-foot">
        <button type="button" className="hmi-btn" onClick={onCancel}>取消</button>
        <button type="button" className="hmi-btn hmi-btn--primary" onClick={submit} disabled={devices.length === 0 || busy}>
          {mode === 'copy' ? '创建副本' : '创建信号'}
        </button>
      </footer>
    </aside>
  )
}
