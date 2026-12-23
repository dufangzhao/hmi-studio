import { useEffect, useState } from 'react'
import type { AlarmEvent, TagReference } from '../contracts'
import { getWidgetManifest, resolveWidgetSlot } from '../core/widgetRegistry'
import { apiClient } from '../services/apiClient'
import { useActiveAlarms } from '../services/realtimeStore'
import { IconSearch } from '../app/icons'
import { formatDateTime, PRIORITY_LABEL, STATE_LABEL, valueText } from './format'
import { matchesOccurrence, traceSteps, type AlarmLocation, type TraceWindow } from './alarmTraceModel'
import { TrendDialog, type TrendDialogProps } from './TrendDialog'
import './alarmTrace.css'

interface Props extends Pick<TrendDialogProps, 'onClose' | 'onNotify' | 'neutralBrand'> {
  alarm: AlarmEvent
  onLocate?: (location: AlarmLocation) => void
}

export function AlarmTrace({ alarm, neutralBrand, onClose, onNotify, onLocate }: Props) {
  const active = useActiveAlarms().find(item => item.id === alarm.id)
  const [result, setResult] = useState<{ key: string; record: AlarmEvent | null } | null>(null)
  const [range, setRange] = useState<TraceWindow>('30s')
  const [retry, setRetry] = useState(0)
  const refresh = () => setRetry(n => n + 1)
  const key = JSON.stringify([alarm.id, alarm.raisedAtMs, alarm.tagId, alarm.ruleType, active?.state, retry])
  const record = result?.key === key ? result.record : null
  const failed = result?.key === key && !record
  // Read by occurrence ID, even when the user started from a stale history list.
  useEffect(() => {
    let stale = false
    setResult(null)
    void apiClient.listAlarms({ scope: 'history', id: alarm.id, limit: 1 }).then(({ alarms }) => {
      if (stale) return
      setResult({ key, record: alarms[0] && matchesOccurrence(alarms[0], alarm) ? alarms[0] : null })
    }, () => { if (!stale) setResult({ key, record: null }) })
    return () => { stale = true }
  }, [alarm, key])
  useEffect(() => {
    if (record) return
    const dismiss = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [record, onClose])
  if (!record) {
    return <div className="hmi-modal-backdrop">
      <div className="hmi-dialog" role="dialog" aria-modal="true" aria-label="报警追溯">
        <div className="hmi-dialog__head">{failed ? '无法核对这条报警记录' : '正在读取报警记录…'}</div>
        <div className="hmi-dialog__foot">
          {failed && <button className="hmi-btn" onClick={refresh}>重试</button>}
          <button className="hmi-btn" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  }
  return <TrendDialog target={{ tagId: record.tagId }} neutralBrand={neutralBrand} onClose={onClose} onNotify={onNotify}
    event={record} onRefreshEvent={refresh} selectedRange={range} onSelectRange={setRange}
    summary={<AlarmSummary alarm={record} onLocate={onLocate} refresh={retry} />} />
}

function AlarmSummary({ alarm, onLocate, refresh }: Pick<Props, 'alarm' | 'onLocate'> & {refresh: number}) {
  const [refs, setRefs] = useState<TagReference[] | null>(null)
  const [selected, setSelected] = useState('')
  const [failed, setFailed] = useState(false)
  const tagId = alarm.tagId
  const canLocate = Boolean(onLocate)
  useEffect(() => {
    if (!canLocate) return
    const controller = new AbortController()
    setRefs(null)
    setSelected('')
    setFailed(false)
    void apiClient.getTagRefs(tagId, controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (result.tagId !== tagId) { setFailed(true); return }
      const unique = new Map<string, TagReference>()
      for (const ref of result.nodeRefs) unique.set(JSON.stringify([ref.screenId, ref.nodeId]), ref)
      setRefs([...unique.values()])
    }, () => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [canLocate, tagId, refresh])
  const chosen = refs?.length === 1 ? refs[0] : selected ? refs?.[Number(selected)] : undefined
  const label = (ref: TagReference) => {
    if (ref.label && ref.label !== ref.nodeId) return ref.label
    const manifest = getWidgetManifest(ref.widgetId)
    const slot = manifest && resolveWidgetSlot(manifest, ref.slotKey)
    return [manifest?.name ?? ref.widgetId, slot?.label].filter(Boolean).join(' · ')
  }
  return (
    <section className="hmi-trace" aria-label="报警追溯">
      <div className="hmi-trace__bar">
        <span className="hmi-alarm-row__badge" data-priority={alarm.priority}>{PRIORITY_LABEL[alarm.priority]}</span>
        <strong>报警 #{alarm.id}</strong>
        <span>{STATE_LABEL[alarm.state]}</span>
        <span className="hmi-trace__space" />
        {canLocate && (failed ? <span>关联画面读取失败</span> : !refs ? <span>查找画面…</span> :
          !refs.length ? <span>暂无关联画面</span> : <>
            {refs.length > 1 && (
              <select aria-label="关联画面" className="hmi-input" value={selected} onChange={e => setSelected(e.target.value)}>
                <option value="">选择位置（{refs.length}）</option>
                {refs.map((ref, index) => <option key={index} value={index}>
                  {index + 1}. {ref.screenTitle} · {label(ref)}
                </option>)}
              </select>
            )}
            <button type="button" className="hmi-btn hmi-btn--tiny hmi-btn--outline" disabled={!chosen}
              title={chosen ? [chosen.screenTitle, label(chosen), chosen.nodeId].join(' · ') : '请选择位置'}
              onClick={() => { if (chosen) onLocate?.({ ...chosen, tagId }) }}>
              <IconSearch size={14} /> 定位设备
            </button>
          </>)}
      </div>
      <div className="hmi-trace__steps">
        {traceSteps(alarm).map(step => (
          <div key={step.kind} data-kind={step.kind} data-pending={step.at == null}>
            <span>{step.label}</span>
            <strong>{step.at == null ? '待' + step.label : formatDateTime(step.at)}</strong>
            {step.kind === 'raised' && <small>触发值 {valueText(alarm.triggerValue)}
              {alarm.threshold != null && ` · 限值 ${alarm.threshold}`}</small>}
            {step.kind === 'ack' && alarm.ackedBy && <small>{alarm.ackedBy}</small>}
            {step.kind === 'return' && step.at != null && <small>持续 {((step.at - alarm.raisedAtMs) / 1000).toFixed(1)} 秒</small>}
          </div>
        ))}
      </div>
      {alarm.message && <div className="hmi-trace__message" title={alarm.message}>{alarm.message}</div>}
    </section>
  )
}
