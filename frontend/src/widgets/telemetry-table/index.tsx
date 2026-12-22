import type { WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { booleanValue, text } from '../_shared/props'
import { formatCellReading } from '../telemetry-card'
import './telemetry-table.css'

export interface TelemetryTableRow {
  label: string
}

export interface TelemetryTableColumn {
  title: string
  unit?: string
  decimals?: number
  align?: 'left' | 'center' | 'right'
  format?: 'decimal' | 'integer' | 'hex'
}

function parseTableRows(raw: unknown): TelemetryTableRow[] {
  if (!Array.isArray(raw)) return []
  return raw.map((item, idx) => {
    if (typeof item === 'string') return { label: item }
    if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).label === 'string') {
      return { label: (item as Record<string, unknown>).label as string }
    }
    return { label: `行 ${idx + 1}` }
  })
}

function parseTableColumns(raw: unknown): TelemetryTableColumn[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => ({
      title: typeof item.title === 'string' ? item.title : `列 ${idx + 1}`,
      unit: typeof item.unit === 'string' ? item.unit : '',
      decimals: typeof item.decimals === 'number' && Number.isFinite(item.decimals) ? item.decimals : 2,
      align: item.align === 'left' || item.align === 'center' ? item.align : 'right',
      format: item.format === 'integer' || item.format === 'hex' ? item.format : 'decimal',
    }))
}

export default function TelemetryTable({ props, values, tagBindings, mode }: WidgetRenderProps) {
  const title = text(props, 'title')
  const showHeader = booleanValue(props, 'showHeader', true)
  const rowHeaderTitle = text(props, 'rowHeaderTitle', '项目')
  const striped = booleanValue(props, 'striped', true)
  const compact = booleanValue(props, 'compact', true)
  const rows = parseTableRows(props.rows)
  const columns = parseTableColumns(props.columns)

  return (
    <div className="hmi-widget hmi-telemetry-table" data-compact={compact}>
      {title && <div className="hmi-telemetry-table-title">{title}</div>}
      <div className="hmi-telemetry-table-wrap">
        <table>
          {showHeader && (
            <thead>
              <tr>
                <th>{rowHeaderTitle}</th>
                {columns.map((col, ci) => (
                  <th key={ci}>
                    {col.title}
                    {col.unit ? <span className="hmi-telemetry-table-unit">({col.unit})</span> : null}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {rows.map((row, ri) => (
              <tr key={ri} data-striped={striped}>
                <td className="hmi-telemetry-table-row-head">{row.label}</td>
                {columns.map((col, ci) => {
                  const slotKey = `cell_r${ri + 1}_c${ci + 1}`
                  const runtime = values[slotKey]
                  const boundTagId = tagBindings?.[slotKey] || runtime?.id
                  const reliable = runtime !== undefined && isQualityReliable(runtime.quality)
                  const display = formatCellReading(runtime, col)
                  const clickable = mode === 'run' && Boolean(boundTagId)
                  return (
                    <td
                      key={ci}
                      className="hmi-telemetry-table-cell"
                      data-align={col.align ?? 'right'}
                      data-quality={runtime?.quality ?? 'bad'}
                      data-clickable={clickable}
                      title={reliable ? `${row.label} ${col.title}: ${boundTagId}` : boundTagId ? `${row.label} ${col.title}: ${boundTagId}（通讯中断 / 质量异常）` : '未绑定测点'}
                      onClick={clickable
                        ? () => window.dispatchEvent(new CustomEvent('hmi:open-trend', { detail: { tagId: boundTagId } }))
                        : undefined}
                    >
                      {display}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
