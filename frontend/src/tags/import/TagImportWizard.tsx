import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import type { DiagnosticsReport } from '../../contracts'
import { HmiApiError } from '../../services/apiClient'
import {
  buildAutoMapping,
  buildMappingIssues,
  buildMappingWarnings,
  detectHeaderContext,
  headersOf,
  IMPORT_FIELDS,
  IMPORT_FIELDS_BY_GROUP,
} from './columns'
import { CSV_PROTECTION_HINT, downloadTagCatalog, downloadTagTemplate, restoreTagCsvText } from './csv'
import {
  buildTagImportPreview,
  type TagImportPreviewInput,
} from './merge'
import type {
  ImportFieldKey,
  ImportIssue,
  ImportRowResult,
  ModbusNumberingMode,
  ParsedTagSheet,
  TagImportDefaults,
  TagImportPreview,
  TagImportWizardProps,
  TwinCatUpdateField,
} from './types'
import {
  cellText,
  describeModbusMode,
  normalizeModbusArea,
  parseModbusAddress,
  parseZeroBasedOffset,
} from './values'
import './import.css'

type WizardStep = 'source' | 'mapping' | 'preview'
type ParsePhase = 'idle' | 'loading' | 'ready' | 'error'
type ValidatePhase = 'idle' | 'loading' | 'ready' | 'error'
type RowFilter = 'all' | 'added' | 'modified' | 'unchanged' | 'error' | 'unmatched' | 'conflict'

const ROW_STATUS_LABEL: Record<ImportRowResult['status'], string> = {
  added: '新增',
  modified: '修改',
  unchanged: '无变化',
  error: '错误',
}

function rowStatusLabel(row: ImportRowResult): string {
  if (row.errors.some((issue) => issue.code === 'UNMATCHED_ID')) return '未匹配'
  return ROW_STATUS_LABEL[row.status]
}

const ACCESS_LABEL = { ro: 'ro 只读', rw: 'rw 读写', wo: 'wo 只写' } as const
const AREA_LABEL = {
  coil: '线圈（Digital outputs / coils）',
  discreteInput: '离散输入（Digital inputs）',
  holdingRegister: '保持寄存器（Output registers）',
  inputRegister: '输入寄存器（Input registers）',
} as const
const MODBUS_MODES: readonly ModbusNumberingMode[] = ['offset', 'modbus-area', 'modbus-1-based']
const SUPPORTED_EXTENSIONS = ['.xls', '.xlsx', '.csv', '.xml', '.tcgvl']
const TWINCAT_SOURCE = { plcopen: 'TwinCAT · PLCopen XML', tcgvl: 'TwinCAT · TcGVL' }
const TWINCAT_COLUMNS = ['信号编号', '信号名称', '分组', '数据类型', '初始值']
const TWINCAT_MAPPING = { 0: 'id', 1: 'name', 2: 'group', 3: 'dataType', 4: 'initialValue' } as const
const TWINCAT_FIELDS: readonly [TwinCatUpdateField, string][] = [
  ['name', '名称'], ['group', '分组'], ['dataType', '数据类型'], ['initialValue', '初始值'],
]

/** 点表管理窗口内的表格导入视图。文件解析与完整校验均由调用方注入的本地服务完成。 */
export function TagImportWizard(props: TagImportWizardProps) {
  const latest = useRef(props)
  latest.current = props

  const [step, setStep] = useState<WizardStep>('source')
  const [file, setFile] = useState<File | null>(null)
  const [encoding, setEncoding] = useState<'auto' | 'utf-8' | 'gb18030'>('auto')
  const [sheetIndex, setSheetIndex] = useState(0)
  const [sheetNames, setSheetNames] = useState<string[]>([])
  const [parsed, setParsed] = useState<ParsedTagSheet | null>(null)
  const [parsePhase, setParsePhase] = useState<ParsePhase>('idle')
  const [parseError, setParseError] = useState('')
  const [retryToken, setRetryToken] = useState(0)
  const [headerRowIndex, setHeaderRowIndex] = useState(0)
  const [mapping, setMapping] = useState<Record<number, ImportFieldKey | null>>({})
  const [defaults, setDefaults] = useState<TagImportDefaults>({})
  const [preserveExisting, setPreserveExisting] = useState<ReadonlySet<TwinCatUpdateField>>(new Set())
  const [filter, setFilter] = useState<RowFilter>('all')
  const [validatePhase, setValidatePhase] = useState<ValidatePhase>('idle')
  const [validateReport, setValidateReport] = useState<DiagnosticsReport | null>(null)
  const [validateError, setValidateError] = useState('')
  const [applyError, setApplyError] = useState('')
  const [applied, setApplied] = useState(false)

  const parseAbort = useRef<AbortController | null>(null)
  const validateAbort = useRef<AbortController | null>(null)
  const parseToken = useRef(0)
  const validateToken = useRef(0)
  const alive = useRef(true)
  const stepHeading = useRef<HTMLHeadingElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const lastStep = useRef<WizardStep>('source')
  const sourceKind = twinCatSource(file?.name)
  const sheetLabel = sourceKind ? '变量表' : '工作表'

  useLayoutEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      parseAbort.current?.abort()
      validateAbort.current?.abort()
    }
  }, [])

  useLayoutEffect(() => {
    if (step === lastStep.current) return
    lastStep.current = step
    if (step === 'source') fileInput.current?.focus()
    else stepHeading.current?.focus()
  }, [step])

  useEffect(() => {
    if (!file) {
      setParsed(null)
      setParsePhase('idle')
      return
    }
    if (!hasSupportedExtension(file.name)) {
      setParsed(null)
      setParsePhase('error')
      setParseError('请选择 .xls、.xlsx、.csv、.xml 或 .TcGVL 文件。')
      return
    }
    const token = ++parseToken.current
    parseAbort.current?.abort()
    const controller = new AbortController()
    parseAbort.current = controller
    setParsed(null)
    setParsePhase('loading')
    setParseError('')
    resetValidation()
    latest.current.parseFile(file, sheetIndex, sourceKind ? 'auto' : encoding, controller.signal).then(
      (result) => {
        if (!alive.current || controller.signal.aborted || token !== parseToken.current) return
        if (sourceKind && !isTwinCatSheet(result, sourceKind, sheetIndex)) {
          setParsePhase('error')
          setParseError('HMI 服务返回的变量表格式不符。请重试解析或重新选择文件。')
          return
        }
        const sheet = file.name.toLowerCase().endsWith('.csv') ? restoreTagCsvText(result) : result
        setSheetNames(sheet.sheets)
        setParsed(sheet)
        setParsePhase('ready')
        const header = sourceKind ? 0 : defaultHeaderIndex(sheet.rows)
        setHeaderRowIndex(header)
        setMapping(sourceKind ? TWINCAT_MAPPING : buildAutoMapping(sheet.rows, header, sheet.sheets, sheet.sheetIndex))
      },
      (cause) => {
        if (!alive.current || controller.signal.aborted || token !== parseToken.current
          || (cause instanceof Error && cause.name === 'AbortError')) return
        setParsed(null)
        setParsePhase('error')
        const failure = getWorksheetFailure(cause, sheetIndex)
        if (failure) setSheetNames(failure.sheets)
        setParseError(failure?.message ?? describeCause(cause, '解析文件失败'))
      },
    )
    return () => controller.abort()
    // parseFile 由 ref 读取，避免调用方内联回调导致重复解析。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, sheetIndex, encoding, retryToken, sourceKind])

  const headers = parsed ? headersOf(parsed.rows, headerRowIndex) : []
  const headerContext = useMemo(
    () => detectHeaderContext(parsed?.sheets ?? [], parsed?.sheetIndex ?? 0, headers),
    [parsed, headers],
  )
  const mappingIssues = useMemo(() => buildMappingIssues(headers, mapping), [headers, mapping])
  const mappingWarnings = useMemo(
    () => buildMappingWarnings(headers, mapping, headerContext),
    [headers, mapping, headerContext],
  )

  const preview = useMemo<TagImportPreview | null>(() => {
    if (step !== 'preview' || !parsed) return null
    return buildTagImportPreview({
      catalog: props.catalog,
      rows: parsed.rows,
      headerRowIndex,
      mapping,
      defaults,
      twinCat: sourceKind ? { preserveExisting } : undefined,
    })
    // latest.current 只保存回调；预览必须随当前草稿一起更新。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, parsed, headerRowIndex, mapping, defaults, props.catalog, sourceKind, preserveExisting])

  const existingIds = useMemo(() => new Set(props.catalog.tags.map(tag => tag.id)), [props.catalog])
  const nativeRows = useMemo(() => new Map(sourceKind
    ? parsed?.rows.slice(1).map(row => [cellText(row.cells[0]), row.cells])
    : undefined), [parsed, sourceKind])
  const nativeExistingCount = [...nativeRows.keys()].filter(id => existingIds.has(id)).length
  const nativeAddedCount = nativeRows.size - nativeExistingCount
  const nativeDeviceSelected = props.catalog.devices.some(device => device.id === defaults.deviceId)

  const dataRowCount = parsed ? Math.max(0, parsed.rows.length - headerRowIndex - 1) : 0
  const modbusExample = useMemo(() => {
    if (!parsed) return null
    const addressColumn = columnOf(mapping, 'modbusAddress')
    const offsetColumn = columnOf(mapping, 'modbusOffset')
    const areaColumn = columnOf(mapping, 'modbusArea')
    function areaOf(rowNumber: number) {
      const row = parsed?.rows.find(r => r.rowNumber === rowNumber)
      const raw = areaColumn === undefined || !row ? '' : cellText(row.cells[areaColumn]).trim()
      if (!raw) return defaults.modbusArea ?? null
      const area = normalizeModbusArea(raw)
      return area.ok ? area.value : null
    }
    if (addressColumn !== undefined) {
      const sample = firstValue(parsed, headerRowIndex + 1, addressColumn)
      if (!sample) return { tone: 'muted' as const, text: '已映射 Modbus 地址列，但数据行为空。' }
      if (!defaults.modbusMode) {
        return {
          tone: 'warn' as const,
          text: `第 ${sample.rowNumber} 行「${sample.text}」：请先选择编号方式，导入不会自动换算。`,
        }
      }
      const parsedAddress = parseModbusAddress(sample.text, defaults.modbusMode)
      if (!parsedAddress.ok) {
        return { tone: 'error' as const, text: `第 ${sample.rowNumber} 行「${sample.text}」：${parsedAddress.message}` }
      }
      const areaText = parsedAddress.value.area ?? areaOf(sample.rowNumber)
      const areaLabel = areaText ? AREA_LABEL[areaText] : '尚未选择区域'
      return {
        tone: 'ok' as const,
        text: `第 ${sample.rowNumber} 行「${sample.text}」→ ${areaLabel}，偏移 ${parsedAddress.value.offset}`,
      }
    }
    if (offsetColumn !== undefined) {
      const sample = firstValue(parsed, headerRowIndex + 1, offsetColumn)
      if (!sample) return { tone: 'muted' as const, text: '已映射 Modbus 偏移列，但数据行为空。' }
      const parsedOffset = parseZeroBasedOffset(sample.text)
      const area = areaOf(sample.rowNumber)
      return parsedOffset.ok
        ? {
            tone: 'ok' as const,
            text: `第 ${sample.rowNumber} 行「${sample.text}」→ 零基偏移 ${parsedOffset.value}${area ? `，区域 ${AREA_LABEL[area]}` : '；区域未选择，不会自动套用区域'}`,
          }
        : { tone: 'error' as const, text: `第 ${sample.rowNumber} 行：${parsedOffset.message}` }
    }
    return null
  }, [parsed, mapping, headerRowIndex, defaults.modbusMode, defaults.modbusArea])

  function resetValidation(): void {
    validateToken.current += 1
    validateAbort.current?.abort()
    validateAbort.current = null
    setValidatePhase('idle')
    setValidateReport(null)
    setValidateError('')
    setApplyError('')
  }

  function selectFile(event: ChangeEvent<HTMLInputElement>): void {
    const next = event.target.files?.[0] ?? null
    parseAbort.current?.abort()
    setFile(next)
    setSheetNames([])
    setParsed(null)
    setParsePhase(next ? 'loading' : 'idle')
    setParseError('')
    setSheetIndex(0)
    setHeaderRowIndex(0)
    setMapping({})
    setDefaults({})
    setPreserveExisting(new Set())
    setStep('source')
    setFilter('all')
    setApplied(false)
    resetValidation()
  }

  function selectSheet(nextIndex: number): void {
    if (nextIndex === sheetIndex) return
    parseAbort.current?.abort()
    setSheetIndex(nextIndex)
    setParsed(null)
    setParsePhase('loading')
    setStep('source')
    if (sourceKind) {
      setDefaults({})
      setPreserveExisting(new Set())
    }
    setApplied(false)
    resetValidation()
  }

  function selectHeader(nextHeader: number): void {
    setHeaderRowIndex(nextHeader)
    if (parsed) {
      setMapping(buildAutoMapping(parsed.rows, nextHeader, parsed.sheets, parsed.sheetIndex))
    }
    setApplied(false)
    resetValidation()
  }

  function remapColumn(column: number, key: ImportFieldKey | null): void {
    setMapping((current) => ({ ...current, [column]: key }))
    setApplied(false)
    resetValidation()
  }

  function updateDefaults(patch: Partial<TagImportDefaults>): void {
    setDefaults((current) => ({ ...current, ...patch }))
    setApplied(false)
    resetValidation()
  }

  function toggleExistingUpdate(field: TwinCatUpdateField): void {
    setPreserveExisting((current) => {
      const next = new Set(current)
      if (next.has(field)) next.delete(field)
      else next.add(field)
      return next
    })
    setApplied(false)
    resetValidation()
  }

  function goTo(target: WizardStep): void {
    if (target !== 'preview') {
      resetValidation()
      setApplied(false)
    }
    setStep(target)
  }

  function cancel(): void {
    parseAbort.current?.abort()
    validateAbort.current?.abort()
    latest.current.onCancel()
  }

  function freshPreview(): TagImportPreview | null {
    if (!parsed) return null
    const input: TagImportPreviewInput = {
      catalog: latest.current.catalog,
      rows: parsed.rows,
      headerRowIndex,
      mapping,
      defaults,
      twinCat: sourceKind ? { preserveExisting } : undefined,
    }
    return buildTagImportPreview(input)
  }

  async function runFullValidation(applyAfter: boolean): Promise<void> {
    const candidate = freshPreview()
    if (!candidate) return
    if (!candidate.applicable) {
      setApplyError('预览仍有错误或尚未完成映射，整批不会应用。请返回修正。')
      setStep('preview')
      return
    }
    const sourceCatalog = latest.current.catalog
    validateAbort.current?.abort()
    const controller = new AbortController()
    validateAbort.current = controller
    const token = ++validateToken.current
    setValidatePhase('loading')
    setValidateError('')
    setApplyError('')
    try {
      const report = await latest.current.validate(candidate.catalog, controller.signal)
      if (!alive.current || controller.signal.aborted || token !== validateToken.current) return
      setValidateReport(report)
      setValidatePhase('ready')
      if (report.errorCount > 0 || !report.valid) {
        setApplyError('完整校验发现阻断错误，未应用任何改动。请修正后重试。')
        return
      }
      if (applyAfter) {
        // 校验期间草稿可能被其他编辑更新；保留本地预览，不能把旧候选写回去。
        if (latest.current.catalog !== sourceCatalog) {
          setApplyError('点表草稿在校验期间已更新，请重新生成预览后再应用。')
          return
        }
        setApplied(true)
        latest.current.onApply(candidate.catalog)
      }
    } catch (cause) {
      if (!alive.current || controller.signal.aborted || token !== validateToken.current) return
      setValidatePhase('error')
      setValidateError(describeCause(cause, '候选点表校验失败'))
      setApplyError('候选校验未完成，未应用任何改动。请重试。')
    }
  }

  const canLeaveSource = Boolean(parsed && parsePhase === 'ready' && (sourceKind ? dataRowCount : parsed.rows.length) > 0)
  const filteredRows = preview ? rowsForDisplay(preview.rows, filter) : []
  const shownRows = filteredRows.slice(0, 500)
  const hiddenCount = filteredRows.length - shownRows.length
  const appliesCount = preview ? preview.counts.added + preview.counts.modified : 0

  return (
    <section className="hmi-tag-import" aria-label="从表格导入点表">
      <header className="hmi-tag-import__head">
        <div>
          <h3 className="hmi-tag-import__title" id="hmi-tag-import-title">从表格导入点表</h3>
          <p className="hmi-tag-import__intro">
            支持 Excel、CSV、TwinCAT PLCopen XML 和 TcGVL。文件只交给本地 HMI 服务读取。
            导入先按信号编号合并并显示差异，应用后仍需在点表窗口点击保存。
          </p>
        </div>
        <ol className="hmi-tag-import__steps" aria-label="导入步骤">
          {([
            ['source', '1 选择文件'],
            ['mapping', sourceKind ? '2 核对导入设置' : '2 核对列'],
            ['preview', '3 预览差异'],
          ] as const).map(([key, label]) => (
            <li key={key} data-active={step === key} data-done={stepIndex(step) > stepIndex(key)}>
              {label}
            </li>
          ))}
        </ol>
      </header>

      {step === 'source' ? (
        <div className="hmi-tag-import__body">
          <section className="hmi-tag-import__panel" aria-label="选择表格文件">
            <label className="hmi-form__row">
              <span className="hmi-form__label">点表文件</span>
              <input
                className="hmi-input hmi-tag-import__file"
                type="file"
                ref={fileInput}
                accept={SUPPORTED_EXTENSIONS.join(',')}
                aria-label="选择点表文件"
                onChange={selectFile}
              />
            </label>
            {sourceKind && <p className="hmi-form__hint">文件来源 · {TWINCAT_SOURCE[sourceKind]}</p>}
            {!sourceKind && (
              <>
                <p className="hmi-form__hint">
                  模板包含中文表头和示例；支持 Siemens PLCTags 英文表头与倍福 TF6250 区域名称。
                  文件格式无需安装 Office。
                </p>
                <div className="hmi-tag-import__actions">
                  <button
                    type="button" className="hmi-btn hmi-btn--outline"
                    onClick={() => { downloadTagTemplate(props.catalog.devices[0]?.id ?? 'sim-1') }}
                  >
                    下载中文 CSV 模板
                  </button>
                  <button
                    type="button" className="hmi-btn"
                    onClick={() => { downloadTagCatalog(props.catalog) }}
                  >
                    导出当前点表配置
                  </button>
                </div>
                <p className="hmi-form__hint">
                  导出含 S7 与 Modbus 地址、报警和历史配置，不含实时值或设备通信参数，可直接重新导入。
                  {CSV_PROTECTION_HINT}
                </p>
              </>
            )}

            <div className="hmi-tag-import__grid">
              <label className="hmi-form__row">
                <span className="hmi-form__label">{sheetLabel}</span>
                <select
                  className="hmi-input" aria-label={sheetLabel}
                  value={sheetIndex}
                  disabled={!sheetNames.length}
                  onChange={(event) => selectSheet(Number(event.target.value))}
                >
                  {sheetNames.map((name, index) => (
                    <option key={`${name}-${index}`} value={index}>
                      {sourceKind && sheetNames.indexOf(name) !== sheetNames.lastIndexOf(name)
                        ? `${name}（第 ${index + 1} 个表）` : name || `${sheetLabel} ${index + 1}`}
                    </option>
                  ))}
                  {!sheetNames.length ? <option value={0}>解析后显示{sheetLabel}</option> : null}
                </select>
              </label>
              {!sourceKind && (
                <>
                  <label className="hmi-form__row">
                    <span className="hmi-form__label">CSV 编码（Excel 文件忽略）</span>
                    <select
                      className="hmi-input" aria-label="CSV 编码"
                      value={encoding}
                      disabled={parsePhase === 'loading'}
                      onChange={(event) => {
                        setEncoding(event.target.value as typeof encoding)
                        resetValidation()
                      }}
                    >
                      <option value="auto">自动识别（UTF-8 / GB18030）</option>
                      <option value="utf-8">UTF-8</option>
                      <option value="gb18030">GB18030 / GBK</option>
                    </select>
                  </label>
                  <label className="hmi-form__row">
                    <span className="hmi-form__label">表头所在行</span>
                    <select
                      className="hmi-input" aria-label="表头所在行"
                      value={headerRowIndex}
                      disabled={!parsed || parsePhase === 'loading' || parsed.rows.length === 0}
                      onChange={(event) => selectHeader(Number(event.target.value))}
                    >
                      {(parsed?.rows ?? []).slice(0, 100).map((row, index) => (
                        <option key={`${row.rowNumber}-${index}`} value={index}>
                          第 {row.rowNumber} 行 · {headerPreview(row.cells)}
                        </option>
                      ))}
                      {parsed && parsed.rows.length === 0 ? <option value={0}>没有可用的表头行</option> : null}
                    </select>
                  </label>
                </>
              )}
            </div>

            {parsePhase === 'loading' ? (
              <p className="hmi-alert hmi-alert--inline" role="status">正在本地解析文件…</p>
            ) : null}
            {parsePhase === 'error' ? (
              <div className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">
                <span>{parseError}</span>
                {file ? (
                  <button
                    type="button" className="hmi-btn hmi-btn--tiny"
                    onClick={() => setRetryToken((current) => current + 1)}
                  >
                    重试解析
                  </button>
                ) : null}
              </div>
            ) : null}
            {parsed?.warnings.length ? (
              <div className="hmi-alert hmi-alert--warn hmi-alert--inline" role="status">
                <ul className="hmi-tag-import__list">
                  {parsed.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
                </ul>
              </div>
            ) : null}
            {parsed && (sourceKind ? dataRowCount === 0 : parsed.rows.length === 0) ? (
              <p className="hmi-alert hmi-alert--warn hmi-alert--inline" role="status">
                该{sheetLabel}为空或没有数据行。可切换{sheetLabel}或重新选择文件。
              </p>
            ) : null}
            {parsed && canLeaveSource ? (
              <p className="hmi-form__hint">
                {sourceKind
                  ? `已读取 ${dataRowCount} 个变量。`
                  : `已读取 ${parsed.rows.length} 行，表头行之后有 ${dataRowCount} 行候选数据。`}
              </p>
            ) : null}
          </section>

          <footer className="hmi-tag-import__foot">
            <span className="hmi-muted">{file ? `文件：${file.name}` : '尚未选择文件'}</span>
            <div className="hmi-tag-import__actions">
              <button type="button" className="hmi-btn" onClick={cancel}>取消导入</button>
              <button
                type="button" className="hmi-btn hmi-btn--primary"
                disabled={!canLeaveSource}
                onClick={() => goTo('mapping')}
              >
                {sourceKind ? '下一步：核对导入设置' : '下一步：核对列匹配'}
              </button>
            </div>
          </footer>
        </div>
      ) : null}

      {step === 'mapping' && parsed && sourceKind ? (
        <div className="hmi-tag-import__body">
          <section className="hmi-tag-import__panel" aria-label="TwinCAT 导入设置">
            <h4 className="hmi-section-title" ref={stepHeading} tabIndex={-1}>核对导入设置</h4>
            <p className="hmi-form__hint">
              {TWINCAT_SOURCE[sourceKind]} · {parsed.sheets[parsed.sheetIndex]} · 新增 {nativeAddedCount} 个 · 编号匹配 {nativeExistingCount} 个
            </p>
            {nativeAddedCount > 0 && (
              <div className="hmi-tag-import__grid">
                <label className="hmi-form__row">
                  <span className="hmi-form__label">新增信号的设备</span>
                  <select
                    className="hmi-input" value={defaults.deviceId ?? ''}
                    onChange={(event) => updateDefaults({ deviceId: event.target.value || null })}
                  >
                    <option value="">{props.catalog.devices.length ? '请选择已有设备' : '请先在「设备」页添加设备'}</option>
                    {props.catalog.devices.map((device) => (
                      <option key={device.id} value={device.id}>{device.id} · {device.protocol}</option>
                    ))}
                  </select>
                </label>
                <p className="hmi-form__hint">新增信号为只读（ro），通信地址待补。已有信号保留原设备、权限和地址。</p>
              </div>
            )}
          </section>
          <footer className="hmi-tag-import__foot">
            <button type="button" className="hmi-btn" onClick={() => goTo('source')}>返回选择文件</button>
            <div className="hmi-tag-import__actions">
              <button type="button" className="hmi-btn" onClick={cancel}>取消导入</button>
              <button
                type="button" className="hmi-btn hmi-btn--primary"
                disabled={nativeAddedCount > 0 && !nativeDeviceSelected}
                onClick={() => goTo('preview')}
              >
                下一步：预览差异
              </button>
            </div>
          </footer>
        </div>
      ) : null}

      {step === 'mapping' && parsed && !sourceKind ? (
        <div className="hmi-tag-import__body">
          <section className="hmi-tag-import__panel" aria-label="列匹配">
            <div className="hmi-tag-import__section-head">
              <div>
                <h4 className="hmi-section-title" ref={stepHeading} tabIndex={-1}>列匹配</h4>
                <p className="hmi-form__hint">
                  已按第 {parsed.rows[headerRowIndex]?.rowNumber ?? '—'} 行识别表头。未识别的列保持忽略，
                  不会写入点表；同一个字段只能映射一列。
                </p>
              </div>
              <button
                type="button" className="hmi-btn hmi-btn--tiny"
                onClick={() => setMapping(buildAutoMapping(parsed.rows, headerRowIndex, parsed.sheets, parsed.sheetIndex))}
              >
                重新自动匹配
              </button>
            </div>

            {mappingIssues.length ? (
              <div className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">
                <ul className="hmi-tag-import__list">
                  {mappingIssues.map((issue, index) => <li key={index}>{issue}</li>)}
                </ul>
              </div>
            ) : null}
            {mappingWarnings.length ? (
              <div className="hmi-alert hmi-alert--warn hmi-alert--inline" role="status">
                <ul className="hmi-tag-import__list">
                  {mappingWarnings.map((warning, index) => <li key={index}>{warning}</li>)}
                </ul>
              </div>
            ) : null}

            <div className="hmi-tag-import__mapping-scroll">
              <table className="hmi-tag-import__table">
                <thead>
                  <tr>
                    <th scope="col">列</th>
                    <th scope="col">原始表头</th>
                    <th scope="col">首个数据值</th>
                    <th scope="col">导入字段</th>
                  </tr>
                </thead>
                <tbody>
                  {headers.map((header, column) => {
                    const sample = firstValue(parsed, headerRowIndex + 1, column)
                    const key = mapping[column] ?? null
                    return (
                      <tr key={column} data-ignored={!key}>
                        <td className="tabular-nums">{column + 1}</td>
                        <td>{header || <span className="hmi-muted">（无表头）</span>}</td>
                        <td className="hmi-tag-import__sample">{sample?.text ?? '—'}</td>
                        <td>
                          <select
                            className="hmi-input"
                            aria-label={`第 ${column + 1} 列（${header || '无表头'}）的导入字段`}
                            value={key ?? ''}
                            onChange={(event) => remapColumn(column, (event.target.value || null) as ImportFieldKey | null)}
                          >
                            <option value="">忽略此列</option>
                            {[...IMPORT_FIELDS_BY_GROUP.entries()].map(([group, fields]) => (
                              <optgroup key={group} label={group}>
                                {fields.map((field) => (
                                  <option key={field.key} value={field.key}>
                                    {field.label}{field.requiredForNew ? '（新增必填）' : ''}
                                  </option>
                                ))}
                              </optgroup>
                            ))}
                          </select>
                          {key && IMPORT_FIELDS.find((field) => field.key === key)?.hint ? (
                            <p className="hmi-form__hint">
                              {IMPORT_FIELDS.find((field) => field.key === key)?.hint}
                            </p>
                          ) : null}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <section className="hmi-tag-import__defaults" aria-label="统一默认值">
              <h4 className="hmi-section-title">缺失字段的统一默认值（仅用于新增信号）</h4>
              <p className="hmi-form__hint">
                已有信号的空白单元格始终保留原值。这里的选择只补新增信号缺失的必填项，
                不会把软件中的可写标志自动变成 HMI 写权限。
              </p>
              <div className="hmi-tag-import__grid">
                <label className="hmi-form__row">
                  <span className="hmi-form__label">统一设备</span>
                  <select
                    className="hmi-input" aria-label="统一默认设备"
                    value={defaults.deviceId ?? ''}
                    onChange={(event) => updateDefaults({ deviceId: event.target.value || null })}
                  >
                    <option value="">不指定（缺失时报错）</option>
                    {props.catalog.devices.map((device) => (
                      <option key={device.id} value={device.id}>
                        {device.id} · {device.protocol}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="hmi-form__row">
                  <span className="hmi-form__label">统一读写权限</span>
                  <select
                    className="hmi-input" aria-label="统一默认读写权限"
                    value={defaults.access ?? ''}
                    onChange={(event) => updateDefaults({ access: (event.target.value || null) as TagImportDefaults['access'] })}
                  >
                    <option value="">不指定（缺失时报错，不会授予写权限）</option>
                    <option value="ro">ro · 只读</option>
                    <option value="rw">rw · 读写（明确选择）</option>
                    <option value="wo">wo · 只写（明确选择）</option>
                  </select>
                </label>
                <label className="hmi-form__row">
                  <span className="hmi-form__label">统一 Modbus 区域</span>
                  <select
                    className="hmi-input" aria-label="统一默认 Modbus 区域"
                    value={defaults.modbusArea ?? ''}
                    onChange={(event) => updateDefaults({ modbusArea: (event.target.value || null) as TagImportDefaults['modbusArea'] })}
                  >
                    <option value="">不指定（缺失时报错，不自动套用区域）</option>
                    <option value="coil">线圈（Digital outputs / coils）</option>
                    <option value="discreteInput">离散输入（Digital inputs）</option>
                    <option value="holdingRegister">保持寄存器（Output registers）</option>
                    <option value="inputRegister">输入寄存器（Input registers）</option>
                  </select>
                </label>
                <label className="hmi-form__row">
                  <span className="hmi-form__label">Modbus 地址编号方式</span>
                  <select
                    className="hmi-input" aria-label="Modbus 地址编号方式"
                    value={defaults.modbusMode ?? ''}
                    onChange={(event) => updateDefaults({ modbusMode: (event.target.value || null) as ModbusNumberingMode | null })}
                  >
                    <option value="">请选择（地址列必选，不会自动换算）</option>
                    {MODBUS_MODES.map((mode) => (
                      <option key={mode} value={mode}>{modeLabel(mode)}</option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="hmi-tag-import__rule" aria-live="polite">
                <p className="hmi-form__hint">
                  示例：选择「4xxxx 区编号」时，40001 → 保持寄存器偏移 0；直接偏移模式可写十进制
                  32768 或十六进制 0x8000 / 16#8000（现为 32768）。导入不会自动填写 32768，
                  也不会推测寄存器高低字或字节序。
                  {defaults.modbusMode ? `当前规则：${describeModbusMode(defaults.modbusMode)}。` : ''}
                </p>
                {modbusExample ? (
                  <p className="hmi-tag-import__example" data-tone={modbusExample.tone}>
                    {modbusExample.text}
                  </p>
                ) : (
                  <p className="hmi-tag-import__example" data-tone="muted">
                    尚未映射 Modbus 地址或偏移列。
                  </p>
                )}
              </div>
            </section>
          </section>

          <footer className="hmi-tag-import__foot">
            <span className="hmi-muted">
              {canLeaveSource ? `共 ${dataRowCount} 行数据` : '请先完成文件解析'}
            </span>
            <div className="hmi-tag-import__actions">
              <button type="button" className="hmi-btn" onClick={() => goTo('source')}>返回选择文件</button>
              <button type="button" className="hmi-btn" onClick={cancel}>取消导入</button>
              <button
                type="button" className="hmi-btn hmi-btn--primary"
                disabled={!parsed}
                onClick={() => goTo('preview')}
              >
                下一步：预览差异
              </button>
            </div>
          </footer>
        </div>
      ) : null}

      {step === 'preview' && parsed && preview ? (
        <div className="hmi-tag-import__body">
          <section className="hmi-tag-import__panel" aria-label="导入预览">
            <div className="hmi-tag-import__section-head">
              <div>
                <h4 className="hmi-section-title" ref={stepHeading} tabIndex={-1}>导入预览</h4>
                {sourceKind && <p className="hmi-form__hint">{TWINCAT_SOURCE[sourceKind]} · {parsed.sheets[parsed.sheetIndex]}</p>}
                <p className="hmi-form__hint">
                  以当前点表草稿为基础、按信号编号精确匹配。所有错误都会阻止整批应用；
                  取消或返回不会改变草稿。
                </p>
              </div>
              <div className="hmi-tag-import__counts">
                <span className="hmi-badge" data-status="added">新增 {preview.counts.added}</span>
                <span className="hmi-badge" data-status="modified">修改 {preview.counts.modified}</span>
                <span className="hmi-badge" data-status="unchanged">无变化 {preview.counts.unchanged}</span>
                <span className="hmi-badge" data-status="error">错误 {preview.counts.errors}</span>
                <span className="hmi-badge" data-status="warn">警告 {preview.counts.warnings}</span>
              </div>
            </div>

            <div className="hmi-tag-import__summary" role="status" aria-label="地址表核对结果">
              <span data-tone="ok">匹配成功 {preview.summary.matched}</span>
              <span data-tone={preview.summary.pendingAddress > 0 ? 'warn' : 'muted'}>
                待补地址 {preview.summary.pendingAddress}
              </span>
              <span data-tone={preview.summary.unmatched > 0 ? 'error' : 'muted'}>
                未匹配 {preview.summary.unmatched}
              </span>
              <span data-tone={preview.summary.conflicts > 0 ? 'warn' : 'muted'}>
                冲突 {preview.summary.conflicts}
              </span>
            </div>
            <p className="hmi-form__hint">
              匹配成功 = 编号在当前草稿中找到；待补地址 = 本行仍没有 Modbus 地址；
              未匹配 = 补充地址表里的编号当前不存在，不会据此新建信号；
              冲突 = 同设备同区域占用交叠，HMI013 提示双方都不能进入本批采集。
            </p>

            {sourceKind && nativeExistingCount > 0 && (
              <fieldset className="hmi-tag-import__existing">
                <legend>已有信号使用文件中的字段</legend>
                <p className="hmi-form__hint">取消勾选可为已有信号保留原值。文件里的空白值也会保留原值。</p>
                <div className="hmi-tag-import__actions">
                  {TWINCAT_FIELDS.map(([field, label]) => (
                    <label key={field} className="hmi-tagmanager__check">
                      <input type="checkbox" checked={!preserveExisting.has(field)} onChange={() => toggleExistingUpdate(field)} />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}

            {preview.blockers.length ? (
              <div className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">
                <ul className="hmi-tag-import__list">
                  {preview.blockers.map((blocker, index) => <li key={index}>{blocker}</li>)}
                </ul>
              </div>
            ) : null}
            {preview.errors.length ? (
              <div className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">
                <p>共 {preview.counts.errors} 行错误，整批不会应用。请逐行修正源文件或映射：</p>
                <ul className="hmi-tag-import__list">
                  {preview.errors.slice(0, 200).map((issue, index) => (
                    <li key={index}>{formatIssue(issue)}</li>
                  ))}
                  {preview.errors.length > 200 ? <li>另有 {preview.errors.length - 200} 条错误未显示。</li> : null}
                </ul>
              </div>
            ) : null}
            {preview.warnings.length ? (
              <details className="hmi-tag-import__warnings">
                <summary>警告 {preview.counts.warnings} 条（不阻止应用）</summary>
                <ul className="hmi-tag-import__list">
                  {preview.warnings.slice(0, 200).map((issue, index) => (
                    <li key={index}>{formatIssue(issue)}</li>
                  ))}
                </ul>
              </details>
            ) : null}

            <div className="hmi-tag-import__filters" role="group" aria-label="筛选预览行">
              {([
                ['all', '全部'],
                ['added', '新增'],
                ['modified', '修改'],
                ['unchanged', '无变化'],
                ['unmatched', '未匹配'],
                ['conflict', '冲突'],
                ['error', '错误'],
              ] as const).map(([key, label]) => (
                <button
                  key={key} type="button" className="hmi-btn hmi-btn--tiny"
                  aria-pressed={filter === key}
                  data-active={filter === key}
                  onClick={() => setFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="hmi-tag-import__preview-scroll">
              <table className="hmi-tag-import__table hmi-tag-import__preview">
                <thead>
                  <tr>
                    <th scope="col">{sourceKind ? '表内行' : '源行'}</th>
                    <th scope="col">信号编号</th>
                    <th scope="col">状态</th>
                    {sourceKind && <th scope="col">文件内的变量定义</th>}
                    <th scope="col">字段变化 / 问题</th>
                  </tr>
                </thead>
                <tbody>
                  {shownRows.map((row, index) => (
                    <tr key={`${row.rowNumber}:${index}`} data-status={row.status}>
                      <td className="tabular-nums">{row.rowNumber}</td>
                      <td className="hmi-tag-import__id">{row.id ?? '—'}</td>
                      <td>
                        <span className="hmi-tag-import__status" data-status={row.status}>
                          {rowStatusLabel(row)}
                        </span>
                      </td>
                      {sourceKind && <td><TwinCatVariablePreview cells={nativeRows.get(row.id ?? '')} /></td>}
                      <td>
                        {row.changes.length ? (
                          <ul className="hmi-tag-import__changes">
                            {row.changes.map((change, index) => (
                              <li key={index}>
                                <strong>{change.label}</strong>：
                                <code>{change.before}</code> → <code>{change.after}</code>
                                {change.detail ? <span className="hmi-tag-import__detail">（{change.detail}）</span> : null}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {row.errors.length ? (
                          <ul className="hmi-tag-import__list hmi-tag-import__list--error">
                            {row.errors.map((issue, index) => (
                              <li key={index}>{formatRowIssue(issue)}</li>
                            ))}
                          </ul>
                        ) : null}
                        {row.warnings.length ? (
                          <ul className="hmi-tag-import__list hmi-tag-import__list--warn">
                            {row.warnings.map((issue, index) => (
                              <li key={index}>{formatRowIssue(issue)}</li>
                            ))}
                          </ul>
                        ) : null}
                        {!row.changes.length && !row.errors.length && !row.warnings.length
                          ? <span className="hmi-muted">未检测到字段变化。</span>
                          : null}
                      </td>
                    </tr>
                  ))}
                  {shownRows.length === 0 ? (
                    <tr><td colSpan={sourceKind ? 5 : 4} className="hmi-muted">当前筛选没有行。</td></tr>
                  ) : null}
                </tbody>
              </table>
              {hiddenCount > 0 ? (
                <p className="hmi-form__hint">
                  为保证可读性仅显示前 {shownRows.length} 行，另有 {hiddenCount} 行参与校验与应用。
                </p>
              ) : null}
            </div>

            {validatePhase === 'loading' ? (
              <p className="hmi-alert hmi-alert--inline" role="status">正在运行完整校验…</p>
            ) : null}
            {validatePhase === 'error' ? (
              <p className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">{validateError}</p>
            ) : null}
            {validateReport ? (
              <div
                className={`hmi-alert hmi-alert--inline ${validateReport.errorCount > 0
                  ? 'hmi-alert--error'
                  : validateReport.warningCount > 0 ? 'hmi-alert--warn' : ''}`}
                role="status"
              >
                <p>
                  完整校验：{validateReport.errorCount} 个错误 · {validateReport.warningCount} 个警告
                  {validateReport.errorCount === 0 && validateReport.valid ? ' · 通过' : ''}
                </p>
                {validateReport.diagnostics.length ? (
                  <ul className="hmi-tag-import__list">
                    {validateReport.diagnostics.slice(0, 100).map((item, index) => (
                      <li key={index}>
                        [{item.severity === 'error' ? '错误' : '警告'}] {item.message}
                        <span className="hmi-muted">
                          {' '}（{item.file}{item.line ? `:${item.line}` : ''}{item.path ? ` · ${item.path}` : ''}）
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
            {applyError ? (
              <p className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">{applyError}</p>
            ) : null}
            {applied ? (
              <p className="hmi-alert hmi-alert--inline" role="status">
                已把候选点表交给草稿，请在点表窗口检查并点击保存；导入本身不会保存或改变实时值。
              </p>
            ) : null}
          </section>

          <footer className="hmi-tag-import__foot">
            <span className="hmi-muted">
              {preview.applicable
                ? `新增 ${preview.counts.added} · 修改 ${preview.counts.modified} · 无变化 ${preview.counts.unchanged}`
                : '存在阻断项，整批不会应用'}
            </span>
            <div className="hmi-tag-import__actions">
              <button type="button" className="hmi-btn" onClick={() => goTo('mapping')}>返回修改</button>
              <button type="button" className="hmi-btn" onClick={cancel}>取消导入</button>
              <button
                type="button" className="hmi-btn"
                disabled={!preview.applicable || validatePhase === 'loading' || applied}
                onClick={() => void runFullValidation(false)}
              >
                运行完整校验
              </button>
              <button
                type="button" className="hmi-btn hmi-btn--primary"
                disabled={!preview.applicable || appliesCount === 0 || validatePhase === 'loading' || applied}
                onClick={() => void runFullValidation(true)}
              >
                {applied ? '已应用到草稿' : `应用 ${appliesCount} 条到草稿`}
              </button>
            </div>
          </footer>
        </div>
      ) : null}
    </section>
  )
}

function hasSupportedExtension(name: string): boolean {
  const lower = name.toLowerCase()
  return SUPPORTED_EXTENSIONS.some((extension) => lower.endsWith(extension))
}

function twinCatSource(name?: string): ParsedTagSheet['sourceKind'] {
  const lower = name?.toLowerCase()
  if (lower?.endsWith('.xml')) return 'plcopen'
  if (lower?.endsWith('.tcgvl')) return 'tcgvl'
  return undefined
}

function isTwinCatSheet(
  sheet: ParsedTagSheet, kind: NonNullable<ParsedTagSheet['sourceKind']>, index: number,
): boolean {
  const header = sheet?.rows?.[0]?.cells
  return sheet?.sourceKind === kind && sheet.sheetIndex === index && typeof sheet.sheets?.[index] === 'string'
    && Array.isArray(sheet.warnings)
    && header?.length === TWINCAT_COLUMNS.length
    && TWINCAT_COLUMNS.every((column, index) => column === header[index])
    && sheet.rows.slice(1).every(row =>
      row.cells?.length === TWINCAT_COLUMNS.length
      && typeof row.cells[0] === 'string' && row.cells[0].trim() !== ''
      && (row.cells[1] === null || typeof row.cells[1] === 'string')
      && typeof row.cells[2] === 'string'
      && typeof row.cells[3] === 'string' && /^(BOOL|INT|UINT|DINT|UDINT|REAL|LREAL)$/i.test(row.cells[3])
      && (row.cells[4] === null || typeof row.cells[4] === 'string'),
    )
}

function TwinCatVariablePreview({ cells }: { cells?: ParsedTagSheet['rows'][number]['cells'] }) {
  if (!cells) return null
  return (
    <>
      <code>{cells[3]}{cells[4] !== null ? ` · ${cells[4]}` : ''}</code>
      <div className="hmi-tag-import__description">{cells[1] || '无说明'}</div>
    </>
  )
}

function getWorksheetFailure(cause: unknown, sheetIndex: number): { sheets: string[]; message: string } | null {
  if (!(cause instanceof HmiApiError) || cause.status !== 400
    || (cause.code !== 'INVALID_TAG_CELL' && cause.code !== 'INVALID_TWINCAT_VARIABLE')) return null
  const detail = cause.detail as { sheets?: unknown; sheetIndex?: unknown; message?: unknown }
  if (detail.sheetIndex !== sheetIndex || !Array.isArray(detail.sheets)
    || !detail.sheets.every((name) => typeof name === 'string') || typeof detail.message !== 'string') return null
  return { sheets: detail.sheets, message: detail.message }
}

function defaultHeaderIndex(rows: ParsedTagSheet['rows']): number {
  let firstNonEmpty = -1
  for (let index = 0; index < Math.min(rows.length, 30); index += 1) {
    const nonEmpty = rows[index].cells.filter((cell) => cellText(cell).trim() !== '').length
    if (nonEmpty >= 2) return index
    if (nonEmpty > 0 && firstNonEmpty < 0) firstNonEmpty = index
  }
  return firstNonEmpty >= 0 ? firstNonEmpty : 0
}

function firstValue(
  sheet: ParsedTagSheet,
  fromIndex: number,
  column: number,
): { rowNumber: number; text: string } | null {
  for (let index = fromIndex; index < sheet.rows.length; index += 1) {
    const text = cellText(sheet.rows[index].cells[column]).trim()
    if (text) return { rowNumber: sheet.rows[index].rowNumber, text }
  }
  return null
}

function columnOf(
  mapping: Readonly<Record<number, ImportFieldKey | null>>,
  field: ImportFieldKey,
): number | undefined {
  for (const [column, key] of Object.entries(mapping)) {
    if (key === field) return Number(column)
  }
  return undefined
}

function headerPreview(cells: ParsedTagSheet['rows'][number]['cells']): string {
  const parts = cells.map((cell) => cellText(cell).trim()).filter(Boolean).slice(0, 3)
  const text = parts.join(' | ')
  return text.length > 48 ? `${text.slice(0, 48)}…` : text || '（空行）'
}

function rowsForDisplay(rows: readonly ImportRowResult[], filter: RowFilter): ImportRowResult[] {
  if (filter === 'all') return [...rows]
  if (filter === 'unmatched') {
    return rows.filter((row) => row.errors.some((issue) => issue.code === 'UNMATCHED_ID'))
  }
  if (filter === 'conflict') {
    return rows.filter((row) => row.warnings.some((issue) => issue.code === 'MODBUS_OVERLAP'))
  }
  return rows.filter((row) => row.status === filter)
}

function stepIndex(step: WizardStep): number {
  return step === 'source' ? 0 : step === 'mapping' ? 1 : 2
}

function formatIssue(issue: ImportIssue): string {
  return `第 ${issue.rowNumber} 行 · 列「${issue.column}」：${issue.message}`
}

function formatRowIssue(issue: ImportIssue): string {
  return `列「${issue.column}」：${issue.message}`
}

function modeLabel(mode: ModbusNumberingMode): string {
  if (mode === 'offset') return '直接作为从 0 起的偏移（支持 0x8000）'
  if (mode === 'modbus-1-based') return '区域内从 1 起编号'
  return '4xxxx / 3xxxx / 1xxxx / 0xxxx 区编号'
}

function describeCause(cause: unknown, prefix: string): string {
  if (cause instanceof HmiApiError) {
    const detail = cause.detail as { message?: unknown } | undefined
    if (typeof detail?.message === 'string') return detail.message
  }
  if (cause instanceof TypeError) return `${prefix}。无法连接 HMI 服务。`
  if (cause instanceof Error) {
    return cause.message ? `${prefix}：${cause.message}` : prefix
  }
  return `${prefix}，请稍后重试。`
}
