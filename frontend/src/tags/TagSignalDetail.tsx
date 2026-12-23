import { useMemo, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import type { TagDataType, TagRuntimeValue } from '../contracts'
import { IconClose, IconEdit, IconLock, IconRefs, IconTrash, IconWarning } from '../app/icons'
import { SectionHint } from '../components/SectionHint'
import { Tooltip } from '../components/Tooltip'
import { formatTagValue, isQualityReliable } from '../core/quality'
import {
  MODBUS_AREA_LABELS, MODBUS_AREAS, MODBUS_BYTE_ORDERS, MODBUS_WRITE_FUNCS, modbusNumberingHint, parseModbusOffset,
} from './tagAddress'
import type { EditableDevice, EditableTag, ModbusArea, ModbusByteOrder, ModbusRawType, ModbusWriteFunc, TagPatch, WriteRole } from './tagDraft'
import { applyTagPatch, copyTag, createTag, isBlankTagId, suggestCopyId } from './tagDraft'
import {
  describeModbusOverlap, findModbusOverlaps, isBitArea, isModbusDevice, isRegisterArea, isWritableModbusArea,
  MODBUS_RAW_TYPES, modbusOccupancy, rawTypeLabel, registerWidth,
} from './modbusMapping'
import type { FormIssue, TagFormState } from './tagForm'
import {
  formHasChanges, formInterlocks, isInterlockCandidate, isPermissiveCandidate, patchFromForm, tagFormFromTag,
} from './tagForm'
import { tagTypeInfo, tagTypeLabel, twinCatTypeHint, VISIBLE_TAG_TYPES } from './tagType'
import type { TagUsageReference } from './tagRefs'
import { describeReferenceSource, referencesByScreen } from './tagRefs'

const QUALITY_LABEL: Record<string, string> = {
  good: '正常', simulated: '仿真', uncertain: '不确定', bad: '故障',
}

const WRITE_ROLE_LABELS: Record<WriteRole, string> = {
  operator: '操作员',
  engineer: '工程师',
  admin: '管理员',
}
const WRITE_ROLE_OPTIONS: readonly WriteRole[] = ['operator', 'engineer', 'admin']

function Field({ label, hint, error, unit, children, wide }: {
  label: string
  hint?: string
  error?: string
  children: ReactNode
  wide?: boolean
  unit?: string
}) {
  return (
    <div className="hmi-form__row" data-wide={wide ? 'true' : undefined}>
      <span className="hmi-form__label">{label}</span>
      {unit ? <div className="hmi-tagmanager__number">{children}<span>{unit}</span></div> : children}
      {error ? <span className="hmi-form__error" role="alert">{error}</span> : null}
      {!error && hint ? <span className="hmi-form__hint">{hint}</span> : null}
    </div>
  )
}

function Section({ title, hint, status, children }: { title: string; hint?: string; status?: string; children: ReactNode }) {
  return (
    <section className="hmi-tagmanager__section">
      <header className="hmi-tagmanager__section-head">
        <div className="hmi-tagmanager__signal-heading">
          <h3 className="hmi-section-title">{title}</h3>
          {hint && <SectionHint label={title} content={hint} />}
        </div>
        {status && <span className="hmi-badge hmi-badge--micro">{status}</span>}
      </header>
      {children}
    </section>
  )
}

function addressHint(protocol: EditableDevice['protocol'], bitArea: boolean): string | undefined {
  switch (protocol) {
    case 'modbus-tcp':
    case 'modbus-rtu':
      return '按映射表选区域，偏移从 0 起（支持 0x 和 16#）。\n'
        + (bitArea
          ? '位区只用 bool，比例填 1，偏置填 0。'
          : '按表选原始类型。占两个寄存器时需确认字节序。\n画面值 = 原始值 × 比例 + 偏置。')
    case 'beckhoff-ads':
      return '按 TwinCAT 声明填写完整变量路径和原始类型。\nSTRING 长度应与声明一致。'
    case 's7':
      return '按 PLC 地址表填写。位地址如 DB2.DBX0.0，字地址如 DB1.DBW6，字符串如 DB1.DBS16.20。'
  }
}

function fieldError(errors: readonly FormIssue[], field: string): string | undefined {
  return errors.find((issue) => issue.field === field)?.message
}

function writeLimitsSummary(limits: { min?: number; max?: number; step?: number } | undefined): string {
  if (!limits) return '未设置'
  const parts: string[] = []
  if (limits.min !== undefined) parts.push(`最小 ${limits.min}`)
  if (limits.max !== undefined) parts.push(`最大 ${limits.max}`)
  if (limits.step !== undefined) parts.push(`步长 ${limits.step}`)
  return parts.length > 0 ? parts.join('，') : '空'
}

export interface InterlockPickerBridge {
  active: boolean
  selectedIds: readonly string[]
  onStart: (currentIds: readonly string[]) => void
  onRemove: (id: string) => void
  onStop: () => void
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
  interlockPicker?: InterlockPickerBridge
  onRetryRefs: () => void
  onApply: (patch: TagPatch) => void
  onCopy: () => void
  onDelete: () => void
  onBack: () => void
}

export function TagSignalDetail({
  tag, tags, devices, values, refs, refsLoading, refsError, busy, interlockPicker,
  onRetryRefs, onApply, onCopy, onDelete, onBack,
}: TagSignalDetailProps) {
  const [form, setForm] = useState<TagFormState>(() => tagFormFromTag(tag))
  const [errors, setErrors] = useState<FormIssue[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [permissiveQuery, setPermissiveQuery] = useState('')

  // 左侧列表勾选联锁时同步到表单草稿，且当前渲染立即反映最新勾选，绝不覆盖其他未应用的字段修改。
  // 同时保留精确编号数组，避免含首尾空格、逗号或分号的编号经 join/parse 后被误截。
  const pickerIds = interlockPicker?.active ? interlockPicker.selectedIds : null
  const pickerKey = pickerIds ? JSON.stringify(pickerIds) : null
  const [seenPickerKey, setSeenPickerKey] = useState<string | null>(pickerKey)
  const effectiveForm: TagFormState = pickerIds
    ? { ...form, interlocks: [...pickerIds], interlocksText: pickerIds.join(', ') }
    : form
  if (pickerKey !== seenPickerKey) {
    setSeenPickerKey(pickerKey)
    if (pickerIds) {
      const nextIds = [...pickerIds]
      const nextText = nextIds.join(', ')
      const unchanged = form.interlocks.length === nextIds.length
        && form.interlocks.every((id, index) => id === nextIds[index])
        && form.interlocksText === nextText
      if (!unchanged) {
        setForm((current) => ({ ...current, interlocks: nextIds, interlocksText: nextText }))
        setErrors([])
        setWarnings([])
      }
    }
  }

  const device = devices.find((item) => item.id === effectiveForm.deviceId)
  const preview = useMemo(() => patchFromForm(effectiveForm, tag, device, { tags }), [effectiveForm, tag, device, tags])
  const dirty = useMemo(() => formHasChanges(effectiveForm, tag, device, { tags }), [effectiveForm, tag, device, tags])
  const previewTag = useMemo(() => applyTagPatch(tag, preview.patch), [tag, preview.patch])
  const occupancy = previewTag.address?.modbus
    ? modbusOccupancy(previewTag.address.modbus, previewTag.dataType, device)
    : null
  const addressRange = occupancy && (occupancy.reservation || occupancy.unsupported
    ? occupancy.rangeText : `占用地址 ${occupancy.compactText}`)
  const overlapWarnings = useMemo(() => {
    if (!previewTag.address?.modbus) return []
    const hypothetical = tags.map((item) => item.id === tag.id ? previewTag : item)
    return findModbusOverlaps(hypothetical, devices)
      .filter((item) => item.firstId === tag.id || item.secondId === tag.id)
      .map((item) => describeModbusOverlap(item))
  }, [tags, devices, tag.id, previewTag])
  const shownWarnings = useMemo(
    () => Array.from(new Set([...preview.warnings, ...warnings])),
    [preview.warnings, warnings],
  )
  const runtime = values[tag.id]
  const reliable = runtime ? isQualityReliable(runtime.quality) : false
  const offsetParse = parseModbusOffset(form.modbusOffset)
  const offset = offsetParse.value
  const numberingHint = form.modbusArea ? modbusNumberingHint(form.modbusArea, offset, offsetParse.source) : null
  const refGroups = referencesByScreen(refs)
  const registerArea = form.modbusArea ? isRegisterArea(form.modbusArea) : false
  const bitArea = form.modbusArea ? isBitArea(form.modbusArea) : false
  const writableModbusArea = form.modbusArea !== '' && isWritableModbusArea(form.modbusArea)
  const allowedModbusAreas = form.access === 'ro'
    ? MODBUS_AREAS
    : MODBUS_AREAS.filter(isWritableModbusArea)
  const rawTypeError = fieldError(preview.errors, 'modbusRawType')
  const bitOffsetError = fieldError(preview.errors, 'modbusBitOffset')
  const writeFuncError = fieldError(preview.errors, 'modbusWriteFunc')
  const showBitOffsetField = registerArea && (form.dataType === 'bool' || form.modbusBitOffset.trim() !== '')
  const canConfigureWriteFunc = form.access !== 'ro' && writableModbusArea && form.modbusBitOffset.trim() === ''
  const allowedWriteFuncs = MODBUS_WRITE_FUNCS.filter((item) =>
    form.modbusArea === 'coil' ? item.value === 'fc05' : item.value !== 'fc05',
  )
  const isAdsDevice = device?.protocol === 'beckhoff-ads'
  const source = previewTag.sourceMeta
  const showModbus = isModbusDevice(device)
  const needsByteOrder = occupancy?.width === 2 && !occupancy.reservation && !form.modbusByteOrder
  const isSingleWordRegister = registerArea && (
    occupancy
      ? !occupancy.reservation && !occupancy.unsupported && occupancy.width === 1
      : form.modbusBitOffset.trim() !== '' || registerWidth(form.modbusRawType || form.dataType) === 1
  )
  const byteOrderEmptyLabel = needsByteOrder
    ? '未设置，无法采集'
    : isSingleWordRegister
      ? '默认（ABCD）'
      : '未设置'
  const parsedInterlocks = formInterlocks(effectiveForm)
  const parsedPermissives = effectiveForm.permissives
  const eligibleInterlockCount = useMemo(
    () => tags.filter((item) => isInterlockCandidate(item, tag.id)).length,
    [tags, tag.id],
  )
  const permissiveChoices = useMemo(() => {
    const selected = new Set(parsedPermissives)
    const interlocked = new Set(parsedInterlocks)
    const available = tags.filter((item) => isPermissiveCandidate(item, tag.id)
      && !selected.has(item.id)
      && !interlocked.has(item.id))
    const query = permissiveQuery.trim().toLowerCase()
    const filtered = query
      ? available.filter((item) => item.name.toLowerCase().includes(query) || item.id.toLowerCase().includes(query))
      : available
    return {
      total: available.length,
      items: filtered.map((item) => ({ id: item.id, name: item.name })),
    }
  }, [tags, tag.id, parsedPermissives, parsedInterlocks, permissiveQuery])
  const numericType = form.dataType !== 'bool' && form.dataType !== 'string'
  const writeLimitsError = fieldError(preview.errors, 'writeLimits')
  const interlockErrors = preview.errors.filter((issue) =>
    issue.field === 'interlocks' || issue.field.startsWith('interlocks.'))
  const permissiveErrors = preview.errors.filter((issue) =>
    issue.field === 'permissives' || issue.field.startsWith('permissives.'))
  const roleError = fieldError(preview.errors, 'minWriteRole')
  const policyErrors = preview.errors.filter((issue) =>
    issue.field === 'writeLimits' || issue.field.startsWith('writeLimits.')
    || issue.field === 'minWriteRole'
    || issue.field === 'permissives' || issue.field.startsWith('permissives.')
    || issue.field === 'interlocks' || issue.field.startsWith('interlocks.'))
  const draftWriteLimits = form.writeLimitMin.trim() !== ''
    || form.writeLimitMax.trim() !== ''
    || form.writeLimitStep.trim() !== ''
  const draftWriteLimitErrors = preview.errors.filter((issue) =>
    issue.field === 'writeLimits' || issue.field.startsWith('writeLimits.'))
  const nonNumericWriteLimitsMessage = draftWriteLimitErrors[0]?.message
    ?? '仅数值信号可以设置写入范围。最小值不得大于最大值，步长必须为正数。'
  const showNonNumericWriteLimits = !numericType
    && (draftWriteLimits || previewTag.writeLimits !== undefined)
  const needsNumericLimitsHint = form.access !== 'ro' && numericType
    && device !== undefined && device.protocol !== 'simulator'
    && draftWriteLimitErrors.length === 0
    && (form.writeLimitMin.trim() === '' || form.writeLimitMax.trim() === '')
  const needsModbusWriteFuncHint = form.access !== 'ro' && showModbus
    && form.modbusArea !== '' && writableModbusArea
    && form.modbusBitOffset.trim() === ''
    && writeFuncError === undefined
    && !form.modbusWriteFunc
  const draftRoleRestricted = form.minWriteRole !== 'operator'
  const roHasDraftPolicy = draftWriteLimits || parsedInterlocks.length > 0
    || draftRoleRestricted || parsedPermissives.length > 0
  const roLeftover = roHasDraftPolicy
    || previewTag.writeLimits !== undefined
    || (previewTag.minWriteRole !== undefined && previewTag.minWriteRole !== 'operator')
    || (previewTag.permissives?.length ?? 0) > 0
    || (previewTag.interlocks?.length ?? 0) > 0
  const leftoverParts: string[] = []
  if (previewTag.writeLimits !== undefined) leftoverParts.push(`写入限幅（${writeLimitsSummary(previewTag.writeLimits)}）`)
  else if (draftWriteLimits) leftoverParts.push('写入限幅输入未清除')
  if (previewTag.minWriteRole !== undefined && previewTag.minWriteRole !== 'operator') {
    leftoverParts.push(`最低操作角色（${WRITE_ROLE_LABELS[previewTag.minWriteRole]}）`)
  } else if (draftRoleRestricted) {
    leftoverParts.push('最低操作角色输入未清除')
  }
  if ((previewTag.permissives?.length ?? 0) > 0 || parsedPermissives.length > 0) {
    leftoverParts.push(`许可条件 ${previewTag.permissives?.length ?? parsedPermissives.length} 项`)
  }
  if ((previewTag.interlocks?.length ?? 0) > 0 || parsedInterlocks.length > 0) {
    leftoverParts.push(`联锁 ${previewTag.interlocks?.length ?? parsedInterlocks.length} 项`)
  }

  function patchField<K extends keyof TagFormState>(key: K, value: TagFormState[K]): void {
    if (key === 'access' && value === 'ro' && interlockPicker?.active) interlockPicker.onStop()
    setForm((current) => ({ ...current, [key]: value }))
    setErrors([])
    setWarnings([])
  }

  function clearWritePolicy(): void {
    if (interlockPicker?.active) interlockPicker.onStop()
    setPermissiveQuery('')
    setForm((current) => ({
      ...current,
      allowWrite: false,
      writeLimitMin: '',
      writeLimitMax: '',
      writeLimitStep: '',
      minWriteRole: 'operator',
      permissives: [],
      interlocks: [],
      interlocksText: '',
    }))
    setErrors([])
    setWarnings([])
  }

  function clearWriteLimits(): void {
    setForm((current) => ({ ...current, writeLimitMin: '', writeLimitMax: '', writeLimitStep: '' }))
    setErrors([])
    setWarnings([])
  }

  function addPermissive(id: string): void {
    if (!id || isBlankTagId(id)) return
    setForm((current) => current.permissives.includes(id)
      ? current
      : { ...current, permissives: [...current.permissives, id] })
    setPermissiveQuery('')
    setErrors([])
    setWarnings([])
  }

  function removePermissive(id: string): void {
    setForm((current) => ({ ...current, permissives: current.permissives.filter((item) => item !== id) }))
    setErrors([])
    setWarnings([])
  }

  function removeInterlock(id: string): void {
    if (interlockPicker?.active) {
      interlockPicker.onRemove(id)
    }
    setForm((current) => {
      const nextIds = formInterlocks(current).filter((item) => item !== id)
      return { ...current, interlocks: nextIds, interlocksText: nextIds.join(', ') }
    })
    setErrors([])
    setWarnings([])
  }

  function apply(): void {
    const result = patchFromForm(effectiveForm, tag, device, { tags })
    setErrors(result.errors)
    setWarnings(result.warnings)
    if (result.errors.length > 0) return
    if (Object.keys(result.patch).length === 0) return
    if (interlockPicker?.active) interlockPicker.onStop()
    onApply(result.patch)
  }

  function onFormKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault()
      if (!busy) apply()
    }
  }

  return (
    <aside className="hmi-tagmanager__detail" aria-label="变量属性" onKeyDown={onFormKeyDown}>
      <header className="hmi-tagmanager__detail-head">
        <button type="button" className="hmi-btn hmi-btn--tiny hmi-tagmanager__back" onClick={onBack}>
          返回列表
        </button>
        <div className="hmi-tagmanager__detail-title">
          <span className="hmi-tagmanager__detail-name">{tag.name}</span>
          <span className="hmi-tagmanager__detail-id tabular-nums" aria-label={`编号 ${tag.id}，不可修改`}>
            <IconLock size={11} /> {tag.id}
          </span>
        </div>
        <Tooltip content="复制变量"><button type="button" className="hmi-icon-btn" aria-label="复制变量" onClick={onCopy} disabled={busy}>
          <IconEdit size={14} />
        </button></Tooltip>
        <Tooltip content="删除变量"><button type="button" className="hmi-icon-btn" aria-label="删除变量" onClick={onDelete} disabled={busy}>
          <IconTrash size={14} />
        </button></Tooltip>
      </header>

      <div className="hmi-tagmanager__detail-scroll">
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
        </section>

        <Section title="基础信息" hint="换编号请复制变量。单位只影响显示。初始值与实时读数分开保存，0 和 false 都是有效值。">
          <Field label="变量名称" error={fieldError(preview.errors, 'name')}>
            <input className="hmi-input" value={form.name} onChange={(event) => patchField('name', event.target.value)} />
          </Field>
          <div className="hmi-tagmanager__grid2 hmi-tagmanager__signal-basics">
            <Field label="分组">
              <input className="hmi-input" value={form.group} placeholder="例如 HV/T02" onChange={(event) => patchField('group', event.target.value)} />
            </Field>
            <Field label="所属数据源" error={fieldError(preview.errors, 'deviceId')}>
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
              hint={twinCatTypeHint(form.dataType, isAdsDevice ? form.adsRawType : undefined)}
            >
              <select
                className="hmi-input"
                aria-label="画面数据类型"
                value={form.dataType}
                onChange={(event) => patchField('dataType', event.target.value as TagDataType)}
              >
                {VISIBLE_TAG_TYPES.map((type) => (
                  <option key={type} value={type}>{tagTypeLabel(type)}</option>
                ))}
              </select>
            </Field>
            <Field label="读写权限" error={fieldError(preview.errors, 'access')}>
              <select className="hmi-input" value={form.access} onChange={(event) => patchField('access', event.target.value as TagFormState['access'])}>
                <option value="ro">只读</option>
                <option value="rw">读写</option>
                <option value="wo">只写</option>
              </select>
            </Field>
            <Field label="单位">
              <input className="hmi-input" value={form.unit} placeholder="例如 ℃、kV" onChange={(event) => patchField('unit', event.target.value)} />
            </Field>
            <Field label="显示格式">
              <input className="hmi-input" value={form.format} placeholder="0.0" onChange={(event) => patchField('format', event.target.value)} />
            </Field>
          </div>
          <Field label="初始值" error={fieldError(preview.errors, 'initialValue')}>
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
                    <option value="true">true</option>
                    <option value="false">false</option>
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

        {source && (
          <details className="hmi-tagmanager__section">
            <summary>
              变量来源 · {({ tmc: 'TMC', tpy: 'TPY', xml: 'PLCopen XML', source: '工程源码', 'ads-online': '在线 ADS' })[source.origin]}
              {source.status === 'missing' && <span className="hmi-tagmanager__warn"> · 上次核对未找到</span>}
            </summary>
            <div className="hmi-source-details">
              <span>{source.symbolPath} · {source.rawType}</span>
              {source.rawComment && <span>原注释 · {source.rawComment}</span>}
              {source.arrayBounds && <span>数组范围 · {source.arrayBounds}</span>}
              {source.plcProject && <span>工程 · {source.plcProject}</span>}
              {source.symbolVersion != null && <span>符号版本 · {source.symbolVersion}</span>}
              {source.syncedAt && <span>核对时间 · {new Date(source.syncedAt).toLocaleString('zh-CN')}</span>}
            </div>
          </details>
        )}

        {device && device.protocol !== 'simulator' && <Section
          title="通信地址"
          hint={addressHint(device.protocol, bitArea)}
          status={isAdsDevice ? 'ADS 符号' : undefined}
        >
          {isAdsDevice && form.modbusArea && (
            <button type="button" className="hmi-btn" onClick={() => patchField('modbusArea', '')}>
              移除旧的 Modbus 地址后使用 ADS
            </button>
          )}
          {isAdsDevice
            ? (
              <div role="group" aria-label="倍福 ADS 符号地址">
                <div className="hmi-tagmanager__grid2">
                  <Field
                    label="变量路径"
                    error={fieldError(preview.errors, 'adsSymbolPath')}
                  >
                    <input
                      className="hmi-input hmi-input--code"
                      aria-label="ADS 符号路径"
                      value={form.adsSymbolPath}
                      placeholder="例如 GVL.Temp"
                      spellCheck={false}
                      onChange={(event) => patchField('adsSymbolPath', event.target.value)}
                    />
                  </Field>
                  <Field
                    label="PLC 原始类型"
                    error={fieldError(preview.errors, 'adsRawType')}
                  >
                    <input
                      className="hmi-input hmi-input--code"
                      aria-label="ADS 原始类型"
                      value={form.adsRawType}
                      placeholder="例如 REAL"
                      spellCheck={false}
                      onChange={(event) => patchField('adsRawType', event.target.value)}
                    />
                  </Field>
                  <Field
                    label="STRING 长度（可选）"
                    error={fieldError(preview.errors, 'adsStringLength')}
                  >
                    <input
                      className="hmi-input hmi-input--num"
                      aria-label="ADS STRING 长度"
                      value={form.adsStringLength}
                      placeholder="64"
                      onChange={(event) => patchField('adsStringLength', event.target.value)}
                    />
                  </Field>
                </div>
                <details>
                  <summary>技术详情</summary>
                  <div className="hmi-tagmanager__grid2">
                  <Field
                    label="源索引组（可选，仅诊断）"
                    error={fieldError(preview.errors, 'adsSourceIndexGroup')}
                  >
                    <input
                      className="hmi-input hmi-input--num"
                      aria-label="ADS 源索引组"
                      value={form.adsSourceIndexGroup}
                      placeholder="4040"
                      onChange={(event) => patchField('adsSourceIndexGroup', event.target.value)}
                    />
                  </Field>
                  <Field
                    label="源索引偏移（可选，仅诊断）"
                    error={fieldError(preview.errors, 'adsSourceIndexOffset')}
                  >
                    <input
                      className="hmi-input hmi-input--num"
                      aria-label="ADS 源索引偏移"
                      value={form.adsSourceIndexOffset}
                      placeholder="0"
                      onChange={(event) => patchField('adsSourceIndexOffset', event.target.value)}
                    />
                  </Field>
                  </div>
                </details>
              </div>
            )
            : null}

          {showModbus && <>
          <Field
            label="Modbus 区域"
            error={fieldError(preview.errors, 'modbusArea')}
          >
            <select
              className="hmi-input"
              aria-label="Modbus 区域"
              value={form.modbusArea}
              onChange={(event) => patchField('modbusArea', event.target.value as '' | ModbusArea)}
            >
              <option value="">未配置 Modbus</option>
              {allowedModbusAreas.map((area) => <option key={area} value={area}>{MODBUS_AREA_LABELS[area]}</option>)}
              {form.modbusArea && !allowedModbusAreas.includes(form.modbusArea)
                ? (
                  <option value={form.modbusArea}>
                    {MODBUS_AREA_LABELS[form.modbusArea]}（只读区，与当前权限冲突）
                  </option>
                )
                : null}
            </select>
          </Field>
          {form.modbusArea
            ? (
              <>
                <div className="hmi-tagmanager__grid2">
                  <Field
                    label="偏移（从 0 起）"
                    error={fieldError(preview.errors, 'modbusOffset')}
                    hint={offset !== null && addressRange ? addressRange : undefined}
                  >
                    <input
                      className="hmi-input hmi-input--num"
                      data-conflict={overlapWarnings.length > 0 ? 'true' : undefined}
                      value={form.modbusOffset}
                      placeholder="0 或 0x8000"
                      spellCheck={false}
                      onChange={(event) => patchField('modbusOffset', event.target.value)}
                    />
                  </Field>
                  {showBitOffsetField
                    ? (
                      <Field
                        label="位偏移（0–15）"
                        error={bitOffsetError}
                        hint="LSB=0，对齐 WORD.0..15；仅限只读。"
                      >
                        <input
                          className="hmi-input hmi-input--num"
                          aria-label="Modbus 位偏移"
                          data-conflict={overlapWarnings.length > 0 ? 'true' : undefined}
                          value={form.modbusBitOffset}
                          placeholder="0–15，留空为整字"
                          spellCheck={false}
                          onChange={(event) => patchField('modbusBitOffset', event.target.value)}
                        />
                      </Field>
                    )
                    : null}
                  {registerArea
                    ? (
                      <Field
                        label="寄存器原始类型"
                        error={fieldError(preview.errors, 'modbusRawType')}
                      >
                        <select
                          className="hmi-input"
                          value={form.modbusRawType}
                          onChange={(event) => patchField('modbusRawType', event.target.value as '' | ModbusRawType)}
                        >
                          <option value="">{form.modbusBitOffset.trim() !== '' ? '默认 16 位字（uint16）' : '随变量类型'}</option>
                          {MODBUS_RAW_TYPES.map((type) => (
                            <option key={type} value={type}>
                              {rawTypeLabel(type)} · {tagTypeInfo(type).tcType}
                            </option>
                          ))}
                        </select>
                      </Field>
                    )
                    : null}
                  <Field label="字节序" error={fieldError(preview.errors, 'modbusByteOrder')}>
                    <select
                      className="hmi-input"
                      aria-label="字节序"
                      value={form.modbusByteOrder}
                      onChange={(event) => patchField('modbusByteOrder', event.target.value as '' | ModbusByteOrder)}
                    >
                      <option value="">{byteOrderEmptyLabel}</option>
                      {MODBUS_BYTE_ORDERS.map((order) => <option key={order} value={order}>{order}</option>)}
                    </select>
                  </Field>
                  <Field label="比例" error={fieldError(preview.errors, 'modbusScale')}>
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
                  {canConfigureWriteFunc
                    ? (
                      <Field label="写入功能码" error={writeFuncError}>
                        <select
                          className="hmi-input"
                          aria-label="写入功能码"
                          value={form.modbusWriteFunc}
                          onChange={(event) => patchField('modbusWriteFunc', event.target.value as '' | ModbusWriteFunc)}
                        >
                          <option value="">未设置</option>
                          {allowedWriteFuncs.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                          {form.modbusWriteFunc && !allowedWriteFuncs.some((item) => item.value === form.modbusWriteFunc)
                            ? (
                              <option value={form.modbusWriteFunc}>
                                {MODBUS_WRITE_FUNCS.find((item) => item.value === form.modbusWriteFunc)?.label ?? form.modbusWriteFunc}（与区域不匹配）
                              </option>
                            )
                            : null}
                        </select>
                      </Field>
                    )
                    : null}
                </div>
                {!canConfigureWriteFunc && form.modbusWriteFunc ? (
                  <div className="hmi-tagmanager__inline">
                    <span className="hmi-form__error" role="alert">
                      {writeFuncError ?? (form.access === 'ro'
                        ? '只读变量不支持写入功能码。'
                        : form.modbusBitOffset.trim() !== ''
                          ? '寄存器按位解析仅限只读，不能设置写入功能码。'
                          : '当前 Modbus 区域为只读区，不能设置写入功能码。')}
                    </span>
                    <button
                      type="button"
                      className="hmi-btn hmi-btn--tiny"
                      onClick={() => patchField('modbusWriteFunc', '')}
                    >
                      清除写入功能码
                    </button>
                  </div>
                ) : null}
                {overlapWarnings.length > 0 ? (
                  <div className="hmi-tagmanager__overlap-alert" role="alert" aria-label="Modbus 地址冲突告警">
                    <div className="hmi-tagmanager__overlap-head">
                      <IconWarning size={14} />
                      <strong>地址冲突（重叠双方均无法采集）</strong>
                    </div>
                    <ul>
                      {overlapWarnings.map((message) => <li key={message}>{message}</li>)}
                    </ul>
                  </div>
                ) : null}
                {bitArea && form.modbusRawType && (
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
                )}
                {bitArea && form.modbusBitOffset.trim() !== '' && (
                  <div className="hmi-tagmanager__inline">
                    <span className="hmi-form__error" role="alert">
                      {bitOffsetError ?? '寄存器位偏移只能用于保持寄存器或输入寄存器；线圈和离散输入按位寻址，不需要位偏移。'}
                    </span>
                    <button
                      type="button"
                      className="hmi-btn hmi-btn--tiny"
                      onClick={() => patchField('modbusBitOffset', '')}
                    >
                      清除位偏移
                    </button>
                  </div>
                )}
                {numberingHint && <p className="hmi-form__hint hmi-tagmanager__warn" role="status">{numberingHint}</p>}
              </>
            )
            : null}

          </>}
          {device.protocol === 's7' && (
            <div className="hmi-tagmanager__grid2" role="group" aria-label="西门子 S7 地址参数">
              <Field label="S7 地址" error={fieldError(preview.errors, 's7')}>
                <input
                  className="hmi-input hmi-input--code"
                  aria-label="S7 地址"
                  value={form.s7}
                  spellCheck={false}
                  placeholder="DB2.DBX0.0 / DB1.DBS16.20"
                  onChange={(event) => patchField('s7', event.target.value)}
                />
              </Field>
              {(form.dataType === 'string' || form.s7StringLength.trim() !== '') && (
                <Field label="STRING 长度（可选）" error={fieldError(preview.errors, 's7StringLength')} hint="1–254；未在地址中写 .长度 时必填">
                  <input
                    className="hmi-input hmi-input--num"
                    aria-label="S7 STRING 长度"
                    value={form.s7StringLength}
                    placeholder="20"
                    onChange={(event) => patchField('s7StringLength', event.target.value)}
                  />
                </Field>
              )}
              {(numericType || form.s7Scale.trim() !== '' || form.s7Bias.trim() !== '') && (
                <>
                  <Field label="比例" error={fieldError(preview.errors, 's7Scale')}>
                    <input
                      className="hmi-input hmi-input--num"
                      aria-label="S7 比例"
                      value={form.s7Scale}
                      placeholder="1"
                      onChange={(event) => patchField('s7Scale', event.target.value)}
                    />
                  </Field>
                  <Field label="偏置" error={fieldError(preview.errors, 's7Bias')}>
                    <input
                      className="hmi-input hmi-input--num"
                      aria-label="S7 偏置"
                      value={form.s7Bias}
                      placeholder="0"
                      onChange={(event) => patchField('s7Bias', event.target.value)}
                    />
                  </Field>
                </>
              )}
            </div>
          )}
        </Section>}
        {(!showModbus || !form.modbusArea) && overlapWarnings.length > 0 ? (
          <div className="hmi-tagmanager__overlap-alert" role="alert" aria-label="Modbus 地址冲突告警">
            <div className="hmi-tagmanager__overlap-head">
              <IconWarning size={14} />
              <strong>地址冲突（重叠双方均无法采集）</strong>
            </div>
            <ul>
              {overlapWarnings.map((message) => <li key={message}>{message}</li>)}
            </ul>
          </div>
        ) : null}

        {(form.access !== 'ro' || roLeftover) && (
          <Section
            title="受控写入策略"
            hint="读写或只写权限的变量在开启服务端 HMI_ALLOW_LIVE_CONTROL 后可写入真机；数值须设上下限，Modbus TCP 须配对应写功能码。"
          >
            {form.access === 'ro'
              ? (
                <>
                  <div className="hmi-tagmanager__inline">
                    <span className="hmi-tagmanager__warn" role="alert">
                      当前为只读测点，但遗留了受控写入配置（{leftoverParts.join('、') || '写入策略'}）；真机写入会被拦截。
                    </span>
                    <button type="button" className="hmi-btn hmi-btn--tiny" onClick={clearWritePolicy}>
                      清除写入策略
                    </button>
                  </div>
                  {policyErrors.length > 0 && (
                    <ul className="hmi-tagmanager__error-list" role="alert">
                      {policyErrors.map((issue, index) => (
                        <li key={`${issue.field}-${issue.message}-${index}`}>{issue.message}</li>
                      ))}
                    </ul>
                  )}
                </>
              )
              : (
                <>
                  <div className="hmi-tagmanager__grid2">
                    <Field
                      label="最低操作角色"
                      error={roleError}
                    >
                      <select
                        className="hmi-input"
                        aria-label="最低操作角色"
                        value={form.minWriteRole}
                        onChange={(event) => patchField('minWriteRole', event.target.value as WriteRole)}
                      >
                        {WRITE_ROLE_OPTIONS.map((role) => (
                          <option key={role} value={role}>{WRITE_ROLE_LABELS[role]}</option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  {numericType
                    ? (
                      <>
                        <div className="hmi-tagmanager__grid2">
                          <Field label="最小写入值" error={fieldError(preview.errors, 'writeLimits.min')}>
                            <input
                              className="hmi-input hmi-input--num"
                              aria-label="最小写入值"
                              value={form.writeLimitMin}
                              placeholder="留空"
                              onChange={(event) => patchField('writeLimitMin', event.target.value)}
                            />
                          </Field>
                          <Field label="最大写入值" error={fieldError(preview.errors, 'writeLimits.max')}>
                            <input
                              className="hmi-input hmi-input--num"
                              aria-label="最大写入值"
                              value={form.writeLimitMax}
                              placeholder="留空"
                              onChange={(event) => patchField('writeLimitMax', event.target.value)}
                            />
                          </Field>
                          <Field label="步长" error={fieldError(preview.errors, 'writeLimits.step')}>
                            <input
                              className="hmi-input hmi-input--num"
                              aria-label="写入步长"
                              value={form.writeLimitStep}
                              placeholder="留空"
                              onChange={(event) => patchField('writeLimitStep', event.target.value)}
                            />
                          </Field>
                        </div>
                        {writeLimitsError && <span className="hmi-form__error" role="alert">{writeLimitsError}</span>}
                        {needsNumericLimitsHint && (
                          <p className="hmi-form__hint">真机写入数值变量前，需填写最小写入值和最大写入值。</p>
                        )}
                      </>
                    )
                    : (showNonNumericWriteLimits
                      ? (
                        <div className="hmi-tagmanager__inline">
                          <span className="hmi-form__error" role="alert">
                            {nonNumericWriteLimitsMessage}
                          </span>
                          <button type="button" className="hmi-btn hmi-btn--tiny" onClick={clearWriteLimits}>
                            清除写入限幅
                          </button>
                        </div>
                      )
                      : null)}
                  {needsModbusWriteFuncHint && (
                    <p className="hmi-form__hint">真机写入 Modbus 变量前，需在上方通信地址中选择匹配的写入功能码。</p>
                  )}
                  <div className="hmi-tagmanager__interlock-box" aria-label="许可条件">
                    <div className="hmi-tagmanager__interlock-head">
                      <span className="hmi-form__label">许可条件</span>
                      <span className="hmi-muted tabular-nums">{parsedPermissives.length} 项</span>
                    </div>
                    <p className="hmi-form__hint hmi-tagmanager__interlock-rule">
                      全部为真才允许操作。信号未知时禁止操作。
                    </p>
                    <div className="hmi-tagmanager__inline">
                      <input
                        className="hmi-input"
                        aria-label="搜索许可条件"
                        placeholder="按名称或编号筛选"
                        value={permissiveQuery}
                        onChange={(event) => setPermissiveQuery(event.target.value)}
                      />
                      <select
                        className="hmi-input"
                        aria-label="添加许可条件"
                        value=""
                        disabled={busy || permissiveChoices.total === 0}
                        onChange={(event) => addPermissive(event.target.value)}
                      >
                        <option value="">
                          {permissiveChoices.total === 0
                            ? '暂无可选只读布尔信号'
                            : permissiveChoices.items.length === 0 ? '无匹配项' : '选择许可条件…'}
                        </option>
                        {permissiveChoices.items.map((item) => (
                          <option key={item.id} value={item.id}>{item.name} · {item.id}</option>
                        ))}
                      </select>
                    </div>
                    {permissiveErrors.length > 0 && (
                      <ul className="hmi-tagmanager__error-list" role="alert">
                        {permissiveErrors.map((issue, index) => (
                          <li key={`${issue.field}-${issue.message}-${index}`}>{issue.message}</li>
                        ))}
                      </ul>
                    )}
                    {parsedPermissives.length === 0 ? (
                      <p className="hmi-muted hmi-tagmanager__interlock-empty">未配置许可条件</p>
                    ) : (
                      <ul className="hmi-tagmanager__interlock-list" aria-label="许可条件列表">
                        {parsedPermissives.map((id, index) => {
                          const gate = tags.find((item) => item.id === id)
                          const isSelf = id === tag.id
                          const conflict = parsedInterlocks.includes(id)
                          const invalidGate = isSelf
                            || (gate !== undefined && (gate.dataType !== 'bool' || gate.access !== 'ro'))
                          return (
                            <li
                              key={`${id}-${index}`}
                              className="hmi-tagmanager__interlock-item"
                              data-invalid={(!gate || invalidGate || conflict) ? 'true' : undefined}
                            >
                              <div className="hmi-tagmanager__interlock-meta">
                                <span className="hmi-tagmanager__interlock-name">
                                  {gate ? gate.name : '未找到该点位'}
                                  {isSelf
                                    ? ' · 不能引用自身'
                                    : invalidGate
                                      ? ' · 非只读布尔信号'
                                      : conflict ? ' · 不能同时作为联锁' : ''}
                                </span>
                                <span className="hmi-muted tabular-nums hmi-tagmanager__interlock-id">{id}</span>
                              </div>
                              <button
                                type="button"
                                className="hmi-btn hmi-btn--tiny"
                                aria-label={`移除许可条件 ${id}`}
                                onClick={() => removePermissive(id)}
                              >
                                移除
                              </button>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </div>
                  <div className="hmi-tagmanager__interlock-box" data-picking={interlockPicker?.active ? 'true' : undefined}>
                    <div className="hmi-tagmanager__interlock-head">
                      <span className="hmi-form__label">联锁点位</span>
                      {interlockPicker ? (
                        <button
                          type="button"
                          className={interlockPicker.active ? 'hmi-btn hmi-btn--tiny hmi-btn--primary' : 'hmi-btn hmi-btn--tiny'}
                          disabled={busy || (eligibleInterlockCount === 0 && !interlockPicker.active)}
                          onClick={() => {
                            if (interlockPicker.active) interlockPicker.onStop()
                            else interlockPicker.onStart(parsedInterlocks)
                          }}
                        >
                          {interlockPicker.active
                            ? '完成选择'
                            : eligibleInterlockCount === 0
                              ? '暂无可选布尔变量'
                              : '从左侧列表选择'}
                        </button>
                      ) : null}
                    </div>
                    <p className="hmi-form__hint hmi-tagmanager__interlock-rule">
                      联锁规则：任一联锁点位为 true 或通信异常时禁止写入；全部为 false 且正常时才允许写入。
                    </p>
                    {interlockPicker?.active ? (
                      <p className="hmi-tagmanager__interlock-active" role="status">
                        正在左侧变量表勾选（已选 <span className="tabular-nums">{parsedInterlocks.length}</span> 项），可搜索或切换数据源。
                      </p>
                    ) : null}
                    {interlockErrors.length > 0 && (
                      <ul className="hmi-tagmanager__error-list" role="alert">
                        {interlockErrors.map((issue, index) => (
                          <li key={`${issue.field}-${issue.message}-${index}`}>{issue.message}</li>
                        ))}
                      </ul>
                    )}
                    {parsedInterlocks.length === 0 ? (
                      <p className="hmi-muted hmi-tagmanager__interlock-empty">未配置联锁点位</p>
                    ) : (
                      <ul className="hmi-tagmanager__interlock-list" aria-label="联锁点位列表">
                        {parsedInterlocks.map((id) => {
                          const gate = tags.find((item) => item.id === id)
                          const isSelf = id === tag.id
                          const invalidGate = isSelf || (gate !== undefined && (gate.dataType !== 'bool' || gate.access === 'wo'))
                          return (
                            <li
                              key={id}
                              className="hmi-tagmanager__interlock-item"
                              data-invalid={(!gate || invalidGate) ? 'true' : undefined}
                            >
                              <div className="hmi-tagmanager__interlock-meta">
                                <span className="hmi-tagmanager__interlock-name">
                                  {gate ? gate.name : '未找到该点位'}
                                  {isSelf ? ' · 不能引用自身' : invalidGate ? ' · 非可读布尔信号' : ''}
                                </span>
                                <span className="hmi-muted tabular-nums hmi-tagmanager__interlock-id">{id}</span>
                              </div>
                              <button
                                type="button"
                                className="hmi-btn hmi-btn--tiny"
                                aria-label={`移除联锁 ${id}`}
                                onClick={() => removeInterlock(id)}
                              >
                                移除
                              </button>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </div>
                </>
              )}
          </Section>
        )}

        <Section title="阈值与报警" hint={!form.alarmConfigured ? undefined
          : form.dataType === 'bool' ? '达到所选状态时报警。未设置动作值时不按状态触发。'
            : form.dataType === 'string' ? '文本变量没有数值阈值，报警仅记录状态。'
              : '只填写需要的限值。留空表示不设置，填 0 表示限值为 0。'}>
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
                    <Field label="动作值">
                      <select
                        className="hmi-input"
                        value={form.alarmOnState}
                        onChange={(event) => patchField('alarmOnState', event.target.value as TagFormState['alarmOnState'])}
                      >
                        <option value="">未设置</option>
                        <option value="true">true 时报警</option>
                        <option value="false">false 时报警</option>
                      </select>
                    </Field>
                  )
                  : form.dataType === 'string'
                    ? null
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
                  <Field
                    label="条件持续多久才报警"
                    unit="秒"
                    hint="例如填 3，条件连续满足 3 秒才报警。填 0 或留空则立即报警。"
                    error={fieldError(preview.errors, 'alarm.delaySec')}
                  >
                    <input
                      className="hmi-input hmi-input--num"
                      aria-label="条件持续多久才报警（秒）"
                      value={form.alarmDelaySec}
                      onChange={(event) => patchField('alarmDelaySec', event.target.value)}
                    />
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

        <Section title="历史记录" hint={form.historyConfigured ? '按固定周期记录时需填写采样周期。移除配置会保留已有记录。' : undefined}>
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
                  <Field label="采样周期" unit="秒" error={fieldError(preview.errors, 'history.interval')}>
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
                  <Field label="保留时间" unit="天" error={fieldError(preview.errors, 'history.retention')}>
                    <input className="hmi-input hmi-input--num" value={form.historyRetentionDays} onChange={(event) => patchField('historyRetentionDays', event.target.value)} />
                  </Field>
                </div>
              </>
            )}
        </Section>

        <Section title="使用位置">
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
            ? <p className="hmi-muted">暂无画面引用</p>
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
            if (interlockPicker?.active) interlockPicker.onStop()
            setPermissiveQuery('')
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
  const title = mode === 'copy' ? '复制变量' : '新增变量'
  const device = devices.find((item) => item.id === deviceId)
  const adsRawType = device?.protocol === 'beckhoff-ads' ? source?.address?.ads?.rawType : undefined

  function submit(): void {
    if (busy || devices.length === 0) return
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
      setError('请先选择数据源。')
      return
    }
    if (mode === 'copy' && source) {
      const copy = copyTag(source, trimmed)
      onCreate({ ...copy, name: name.trim() || copy.name, deviceId, dataType, access })
      return
    }
    onCreate(createTag({ id: trimmed, name, deviceId, dataType, access }))
  }

  return (
    <aside className="hmi-tagmanager__detail" aria-label={title}>
      <header className="hmi-tagmanager__detail-head">
        <button type="button" className="hmi-btn hmi-btn--tiny hmi-tagmanager__back" onClick={onBack}>返回列表</button>
        <div className="hmi-tagmanager__detail-title">
          <div className="hmi-tagmanager__signal-heading">
            <span className="hmi-tagmanager__detail-name">{title}</span>
            <SectionHint label={title} content={mode === 'copy'
              ? '请填写新编号。副本保留原地址、报警与历史配置和初始值，请核对通信地址。'
              : '编号区分大小写，保存后不能更改。创建后可在变量属性中填写地址。'} />
          </div>
        </div>
        <button type="button" className="hmi-icon-btn" aria-label="取消" onClick={onCancel}><IconClose size={14} /></button>
      </header>
      <div className="hmi-tagmanager__detail-scroll">
        <div className="hmi-tagmanager__grid2">
          <Field label="变量编号" error={error ?? undefined}>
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
          <Field label="变量名称">
            <input className="hmi-input" value={name} placeholder="例如 T02 上层油温" onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field label="所属数据源">
            <select className="hmi-input" value={deviceId} onChange={(event) => setDeviceId(event.target.value)}>
              {deviceId && !devices.some((item) => item.id === deviceId)
                ? <option value={deviceId}>{deviceId}（不存在）</option>
                : null}
              {devices.map((item) => <option key={item.id} value={item.id}>{item.id}</option>)}
            </select>
          </Field>
          <Field label="画面数据类型" hint={twinCatTypeHint(dataType, adsRawType)}>
            <select
              className="hmi-input"
              aria-label="画面数据类型"
              value={dataType}
              onChange={(event) => setDataType(event.target.value as TagDataType)}
            >
              {VISIBLE_TAG_TYPES.map((type) => (
                <option key={type} value={type}>{tagTypeLabel(type)}</option>
              ))}
            </select>
          </Field>
          <Field label="读写权限">
            <select className="hmi-input" value={access} onChange={(event) => setAccess(event.target.value as TagFormState['access'])}>
              <option value="ro">只读</option>
              <option value="rw">读写</option>
              <option value="wo">只写</option>
            </select>
          </Field>
        </div>
        {devices.length === 0 ? <p className="hmi-form__error">还没有数据源，请先到“数据源”页建立数据源。</p> : null}
      </div>
      <footer className="hmi-tagmanager__detail-foot">
        <button type="button" className="hmi-btn" onClick={onCancel}>取消</button>
        <button type="button" className="hmi-btn hmi-btn--primary" onClick={submit} disabled={devices.length === 0 || busy}>
          {mode === 'copy' ? '创建副本' : '创建变量'}
        </button>
      </footer>
    </aside>
  )
}
