import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PlcopenExportFile, PlcopenExportRequest, TagDefinition, TagsJson } from '../contracts'
import { HmiApiError } from '../services/apiClient'
import { SectionHint } from '../components/SectionHint'
import { Tooltip } from '../components/Tooltip'
import { downloadTagCatalog } from './import/csv'
import { buildTagCatalogXlsx } from './import/xlsx'
import { sourceLabel } from './dataSourceStatus'
import { downloadBlob } from './download'
import { groupOptions } from './tagFilters'
import { tagTypeInfo } from './tagType'
import './import/import.css'

export interface TagTwinCatExportProps {
  rulesPending?: boolean
  catalog: TagsJson
  lockedDeviceId?: string
  signal: AbortSignal
  exportFile: (input: PlcopenExportRequest, signal: AbortSignal) => Promise<PlcopenExportFile>
  onCancel: () => void
}

// Match the service's TwinCAT name rules so each row can show its own error before download.
const RESERVED_WORDS = new Set(`
  ACTION ADD AND ANY ANY_BIT ANY_DATE ANY_DERIVED ANY_ELEMENTARY ANY_INT ANY_MAGNITUDE ANY_NUM ANY_REAL ANY_STRING
  ANY_SIGNED ANY_UNSIGNED ARRAY AS AT BOOL BYTE BY CAL CASE CLASS CONFIGURATION CONSTANT CONTINUE DATE DATE_AND_TIME
  DINT DIV DO DT DWORD ELSE ELSIF END_ACTION END_CASE END_CLASS END_CONFIGURATION END_FOR END_FUNCTION
  END_FUNCTION_BLOCK END_IF END_INTERFACE END_METHOD END_NAMESPACE END_PROGRAM END_PROPERTY END_REPEAT END_RESOURCE
  END_STEP END_STRUCT END_TRANSITION END_TYPE END_UNION END_VAR END_WHILE EXIT EXTENDS FALSE FINAL FOR F_EDGE
  FUNCTION FUNCTION_BLOCK GET IF IMPLEMENTS INITIAL_STEP INT INTERFACE INTERNAL JUMP LDATE LDATE_AND_TIME LDT LINT
  LREAL LTIME LTIME_OF_DAY LTOD LWORD METHOD MOD MUL NAMESPACE NEW NON_RETAIN NOT NULL OF ON OR
  OVERRIDE PERSISTENT POINTER PRIVATE PROGRAM PROPERTY PROTECTED PUBLIC READ_ONLY READ_WRITE REAL REFERENCE
  REPEAT RESOURCE RETAIN RETURN R_EDGE SINT SET STEP STRING STRUCT SUB SUPER TASK THEN THIS TIME TIME_OF_DAY TO TOD
  TRANSITION TRUE TYPE UDINT UINT ULINT UNION UNTIL USINT USING VAR VAR_ACCESS VAR_CONFIG VAR_EXTERNAL VAR_GLOBAL
  VAR_IN_OUT VAR_INPUT VAR_INST VAR_OUTPUT VAR_STAT VAR_TEMP WHILE WITH WORD WSTRING XOR
`.trim().split(/\s+/))

function nameIssue(name: string): string {
  if (!name) return '请填写名称。'
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return '请以英文字母或下划线开头，只用英文字母、数字和下划线。'
  if (name.includes('__') || name.endsWith('_')) return '请去掉连续或末尾的下划线。'
  if (RESERVED_WORDS.has(name.toUpperCase())) return '这是 TwinCAT 保留字，请换一个名称。'
  return ''
}

function suggestedName(id: string): string {
  const [prefix, suffix, extra] = id.split('.')
  return suffix && extra === undefined && /^[A-Za-z_][A-Za-z0-9_]*$/.test(prefix) ? suffix : id
}

function exportDescription(tag: TagDefinition): string {
  const unit = tag.unit?.trim()
  if (!unit || tag.name.includes(`[${unit}]`) || tag.name.includes(`［${unit}］`)) return tag.name
  return `${tag.name} [${unit}]`
}

export function TagTwinCatExport({ catalog, lockedDeviceId, signal, exportFile, onCancel, rulesPending }: TagTwinCatExportProps) {
  const [group, setGroup] = useState<string | null>(null)
  const [groupName, setGroupName] = useState('')
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map())
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [downloaded, setDownloaded] = useState('')
  const groupPicker = useRef<HTMLSelectElement>(null)
  const activeRequest = useRef<AbortController | null>(null)

  useLayoutEffect(() => {
    groupPicker.current?.focus({ preventScroll: true })
    return () => activeRequest.current?.abort()
  }, [signal])

  const groups = useMemo(() => groupOptions(catalog.tags), [catalog.tags])
  const ungroupedCount = catalog.tags.filter(tag => !tag.group).length
  const rows = useMemo(() => {
    if (group === null) return []
    return catalog.tags.filter(tag => (tag.group ?? '') === group).map(tag => ({
      tag,
      name: names.get(tag.id) ?? suggestedName(tag.id),
      description: exportDescription(tag),
      included: !excluded.has(tag.id),
    }))
  }, [catalog.tags, group, names, excluded])
  const nameCounts = new Map<string, number>()
  const selected = rows.filter(row => row.included)
  for (const row of selected) {
    const key = row.name.toUpperCase()
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1)
  }

  const groupError = group === null ? '' : nameIssue(groupName)
  const review = rows.map(row => {
    const duplicate = (nameCounts.get(row.name.toUpperCase()) ?? 0) > 1
    const issue = row.included ? [
      nameIssue(row.name),
      duplicate && '名称重复。TwinCAT 不区分变量名的大小写。',
      row.tag.dataType === 'string' && '暂不支持导出 string。请排除此项。',
    ].filter(Boolean).join(' ') : ''
    return { ...row, issue }
  })
  const canDownload = !loading && selected.length > 0 && !groupError && !review.some(row => row.issue)

  function clearFeedback(): void {
    setError('')
    setDownloaded('')
  }

  function chooseGroup(value: string): void {
    const next = value ? value.slice(1) : null
    setGroup(next)
    setGroupName(next ?? '')
    setNames(new Map())
    setExcluded(new Set())
    clearFeedback()
  }

  const source = catalog.devices.find(device => device.id === lockedDeviceId)
  const filename = source ? `点表-${source.id}` : '点表-全部变量'
  async function downloadExcel() {
    if (signal.aborted || loading || activeRequest.current) return
    const controller = new AbortController()
    activeRequest.current = controller
    setLoading(true)
    clearFeedback()
    try {
      const blob = await buildTagCatalogXlsx(catalog)
      if (!controller.signal.aborted && !signal.aborted) downloadBlob(filename + '.xlsx', blob)
    } catch {
      if (!controller.signal.aborted && !signal.aborted) setError('生成 Excel 文件失败，请重试或下载 CSV。')
    } finally {
      if (activeRequest.current === controller) {
        activeRequest.current = null
        if (!controller.signal.aborted && !signal.aborted) setLoading(false)
      }
    }
  }

  async function download(): Promise<void> {
    if (!canDownload || activeRequest.current || signal.aborted) return
    const variables: PlcopenExportRequest['variables'] = []
    for (const { name, tag, description } of selected) {
      if (tag.dataType === 'string') return
      variables.push({
        name, dataType: tag.dataType, description,
        initialValue: tag.initialValue ?? undefined,
      })
    }
    const request = new AbortController()
    activeRequest.current = request
    const active = AbortSignal.any([request.signal, signal])
    clearFeedback()
    setLoading(true)
    try {
      const file = await exportFile({ groupName, variables }, active)
      if (active.aborted) return
      downloadBlob(file.filename, file.blob)
      setDownloaded(`已开始下载 ${file.filename}`)
    } catch (cause) {
      if (active.aborted || (cause instanceof Error && cause.name === 'AbortError')) return
      const detail = cause instanceof HmiApiError ? cause.detail as { message?: unknown } | undefined : undefined
      setError(typeof detail?.message === 'string' ? detail.message.replaceAll('设备', '数据源')
        : cause instanceof HmiApiError ? '导出失败，请检查变量定义和服务状态后重试。'
        : cause instanceof TypeError ? '无法连接 HMI 服务。请重试。'
        : cause instanceof Error ? cause.message : '导出失败，请重试。')
    } finally {
      if (activeRequest.current === request) {
        activeRequest.current = null
        if (!active.aborted) setLoading(false)
      }
    }
  }

  return (
    <section className="hmi-tag-import" aria-labelledby="hmi-twincat-export-title">
      <header className="hmi-tag-import__head">
        <div>
          <h3 className="hmi-tag-import__title" id="hmi-twincat-export-title">导出上位机点表</h3>
          {rulesPending && <p role="status">正在核对画面联锁，请稍后再导出。</p>}
          <p className="hmi-tag-import__intro">{source ? sourceLabel(source) : '全部变量'} · 共 {catalog.tags.length} 个变量，保留数据源编号</p>
        </div>
        <div className="hmi-tag-import__actions">
          <Tooltip content="下载含数据源编号、通信地址、报警和历史配置的表格">
            <button type="button" className="hmi-btn" disabled={loading || signal.aborted || rulesPending}
              onClick={() => downloadTagCatalog(catalog, filename + '.csv')}>导出 CSV</button>
          </Tooltip>
          <button type="button" className="hmi-btn hmi-btn--primary" disabled={loading || signal.aborted || rulesPending}
            onClick={() => void downloadExcel()}>导出 Excel</button>
        </div>
      </header>
      <div className="hmi-tag-import__panel">
        <div className="hmi-tag-import__heading">
          <h3 className="hmi-tag-import__title">生成 TwinCAT 变量声明</h3>
          <SectionHint label="生成 TwinCAT 变量声明" content="请先选择分组，再核对变量名、类型和初始值。编号为“表名.变量名”时默认取变量名。改名仅影响本次下载。" />
          <span className="hmi-muted">仅下载 XML，不向 PLC 写入。</span>
        </div>
        <div className="hmi-tag-import__grid">
          <label className="hmi-form__row">
            <span className="hmi-form__label">变量分组</span>
            <select ref={groupPicker} className="hmi-input" value={group === null ? '' : 'g' + group}
              disabled={loading} onChange={event => chooseGroup(event.target.value)}>
              <option value="">请选择变量分组</option>
              {groups.map(item => <option key={item.group} value={'g' + item.group}>{item.group}（{item.count}）</option>)}
              {ungroupedCount > 0 && <option value="g">未分组（{ungroupedCount}）</option>}
            </select>
          </label>
          <label className="hmi-form__row">
            <span className="hmi-form__label">导出的变量表名称</span>
            <input className="hmi-input" value={groupName} disabled={group === null || loading}
              aria-invalid={Boolean(groupError)} aria-describedby={groupError ? 'hmi-twincat-group-error' : undefined}
              onChange={event => { setGroupName(event.target.value); clearFeedback() }} />
            {groupError && <span className="hmi-tag-import__list--error" id="hmi-twincat-group-error">{groupError}</span>}
          </label>
        </div>
        {group !== null && (
          <>
            <div className="hmi-tag-import__preview-scroll">
              <table className="hmi-tag-import__table hmi-tag-export__table">
                <thead>
                  <tr>
                    <th scope="col">导出</th>
                    <th scope="col">变量编号</th>
                    <th scope="col">导出变量名</th>
                    <th scope="col">类型</th>
                    <th scope="col">说明</th>
                    <th scope="col">初始值</th>
                  </tr>
                </thead>
                <tbody>
                  {review.map(({ tag, name, description, included, issue }, index) => {
                    const type = tagTypeInfo(tag.dataType)
                    const issueId = `hmi-twincat-variable-${index}-issue`
                    return (
                      <tr key={tag.id} data-ignored={!included}>
                        <td><input type="checkbox" checked={included} disabled={loading} aria-label={`导出 ${tag.id}`}
                          onChange={event => {
                            const checked = event.target.checked
                            setExcluded(current => {
                              const next = new Set(current)
                              if (checked) next.delete(tag.id)
                              else next.add(tag.id)
                              return next
                            })
                            clearFeedback()
                          }} /></td>
                        <td className="hmi-tag-import__id">{tag.id}</td>
                        <td>
                          <input className="hmi-input" value={name} disabled={!included || loading}
                            aria-label={`${tag.id} 的导出变量名`} aria-invalid={Boolean(issue)}
                            aria-describedby={issue ? issueId : undefined}
                            onChange={event => {
                              const value = event.target.value
                              setNames(current => new Map(current).set(tag.id, value))
                              clearFeedback()
                            }} />
                          {issue && <div className="hmi-tag-import__list--error" id={issueId}>{issue}</div>}
                        </td>
                        <td><code>{type.label}</code>{tag.dataType !== 'string' && ` · ${type.tcType}`}</td>
                        <td className="hmi-tag-import__description">{description}</td>
                        <td className="tabular-nums">{tag.initialValue == null ? '—' : String(tag.initialValue)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
        {error && <p className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">{error}</p>}
        {downloaded && <p className="hmi-form__hint" role="status">{downloaded}</p>}
      </div>
      <footer className="hmi-tag-import__foot">
        <span className="hmi-muted tabular-nums" role="status">
          {group === null ? '尚未选择分组' : `已选 ${selected.length} / ${rows.length} 个变量`}
        </span>
        <div className="hmi-tag-import__actions">
          <button type="button" className="hmi-btn" onClick={() => { activeRequest.current?.abort(); onCancel() }}>取消导出</button>
          <button type="button" className="hmi-btn hmi-btn--primary" disabled={!canDownload} onClick={() => void download()}>
            {loading ? '正在生成 XML…' : '下载 PLCopen XML'}
          </button>
        </div>
      </footer>
    </section>
  )
}
