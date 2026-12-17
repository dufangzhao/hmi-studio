import { Tooltip } from '../components/Tooltip'
import type { AdsSymbolsResponse, DeviceReadStatus } from '../contracts'
import type { EditableDevice } from './tagDraft'
import { resolveDataSourceLight, sourceLabel } from './dataSourceStatus'

interface Props {
  device: EditableDevice
  reading?: DeviceReadStatus
  unsaved?: boolean
  tree?: Pick<AdsSymbolsResponse, 'adsState' | 'symbolVersion'> | null
}

export function DataSourceStatusLight({ device, reading, unsaved, tree }: Props) {
  const status = !unsaved && reading?.deviceId === device.id ? reading : undefined
  const light = resolveDataSourceLight(device, status, unsaved)
  const stamp = status?.lastSuccessMs
  const details = (
    <div className="hmi-source-details tabular-nums">
      <strong>{sourceLabel(device)}</strong>
      <div>{light.reason}</div>
      {device.enabled && status?.message && <div>{status.message.replaceAll('设备', '数据源')}</div>}
      {device.pollIntervalMs && <div>读取间隔 {device.pollIntervalMs} ms</div>}
      <div>最近成功读取 {stamp == null ? '暂无记录' : new Date(stamp).toLocaleString('zh-CN', { hour12: false })}</div>
      <div>连续失败 {status?.failureCount ?? '—'} 次</div>
      {device.protocol === 'beckhoff-ads' && <>
        <div>ADS 状态 {status?.adsState ?? tree?.adsState ?? '—'} · 符号版本 {status?.symbolVersion ?? tree?.symbolVersion ?? '—'}</div>
        <div>活动句柄数 {status?.activeHandleCount ?? '—'} · 读取批次数 {status?.batchCount ?? '—'}</div>
        {status?.lastCycleMs != null && <div>最近采集周期 {status.lastCycleMs} ms</div>}
      </>}
      {device.enabled && status?.issues.slice(0, 4).map(({ tagId, message }, index) =>
        <div key={index}>{tagId && `${tagId}：`}{message}</div>)}
    </div>
  )
  return (
    <Tooltip content={details} side="bottom">
      <span className="hmi-source-light" tabIndex={0} data-tone={light.tone}
        aria-label={`${device.id} ${light.label}，${light.reason}`}>{light.label}</span>
    </Tooltip>
  )
}
