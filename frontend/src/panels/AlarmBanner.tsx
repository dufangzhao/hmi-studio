import { Tooltip } from '../components/Tooltip'
import { useMemo } from 'react'
import type { AlarmEvent } from '../contracts'
import { isAlarmHighPriority, isAlarmUnacknowledged } from '../contracts'
import { IconBell, IconClose, IconSound, IconWarning } from '../app/icons'
import { PRIORITY_LABEL, formatClock } from './format'
import './panels.css'

/** 未确认 + 高优先级：只有这一类才触发顶部浮条与告警音。 */
export function urgentAlarms(alarms: readonly AlarmEvent[]): readonly AlarmEvent[] {
  return alarms.filter((alarm) => isAlarmUnacknowledged(alarm) && isAlarmHighPriority(alarm))
}

/** 最新一条（按触发时间倒序；同时间按 `id` 倒序，与后端快照排序一致）。 */
export function latestUrgentAlarm(alarms: readonly AlarmEvent[]): AlarmEvent | null {
  let latest: AlarmEvent | null = null
  for (const alarm of urgentAlarms(alarms)) {
    if (!latest || alarm.raisedAtMs > latest.raisedAtMs ||
      (alarm.raisedAtMs === latest.raisedAtMs && alarm.id > latest.id)) {
      latest = alarm
    }
  }
  return latest
}

export interface AlarmBannerProps {
  alarms: readonly AlarmEvent[]
  /** 未登录或 `viewer`：确认按钮禁用并提示权限。 */
  canAck: boolean
  pending: boolean
  muted: boolean
  onAck: (alarm: AlarmEvent) => void
  onOpenAll: () => void
  onToggleMute: () => void
  onDismiss: () => void
}

/**
 * 高优先级报警浮条：挂在 `.hmi-overlay-stack` 顶部（工具栏下方），
 * 展示最新一条未确认 `critical`/`high` 报警，提供「立即确认 / 查看全部 / 静音」。
 */
export function AlarmBanner(props: AlarmBannerProps) {
  const latest = useMemo(() => latestUrgentAlarm(props.alarms), [props.alarms])
  if (!latest) return null
  const urgent = urgentAlarms(props.alarms)
  const ackDisabled = !props.canAck || props.pending

  return (
    <div className="hmi-alarm-banner" data-priority={latest.priority} role="alert" aria-live="assertive">
      <span className="hmi-alarm-banner__icon" aria-hidden="true">
        {latest.priority === 'critical' ? <IconWarning size={16} /> : <IconBell size={16} />}
      </span>

      <div className="hmi-alarm-banner__main">
        <div className="hmi-alarm-banner__line">
          <span className="hmi-alarm-banner__badge" data-priority={latest.priority}>
            {PRIORITY_LABEL[latest.priority]}
          </span>
          <strong className="hmi-alarm-banner__tag tabular-nums">{latest.tagId}</strong>
          <span className="hmi-alarm-banner__time tabular-nums">{formatClock(latest.raisedAtMs)}</span>
          {urgent.length > 1
            ? <span className="hmi-alarm-banner__more tabular-nums">共 {urgent.length} 条高优先级未确认</span>
            : null}
        </div>
        <div className="hmi-alarm-banner__message">
          {latest.message ?? `${latest.tagId} 触发 ${latest.ruleType} 报警`}
        </div>
      </div>

      <div className="hmi-alarm-banner__actions">
        <Tooltip content={props.canAck ? '确认该报警' : '需要操作员及以上账号才能确认报警'}>
          <button
            type="button" className="hmi-btn hmi-btn--tiny hmi-btn--primary"
            aria-description={props.canAck ? undefined : '需要操作员及以上账号才能确认报警'}
            disabled={ackDisabled}
            onClick={() => props.onAck(latest)}
          >
            {props.pending ? '确认中…' : '立即确认'}
          </button>
        </Tooltip>
        <button type="button" className="hmi-btn hmi-btn--tiny" onClick={props.onOpenAll}>
          查看全部
        </button>
        <Tooltip content={props.muted ? '取消静音' : '静音告警音'}>
          <button
            type="button" className="hmi-icon-btn" aria-label={props.muted ? '取消静音' : '静音告警音'}
            onClick={props.onToggleMute}
          >
            {props.muted ? <IconSound size={13} /> : <IconBell size={13} />}
          </button>
        </Tooltip>
        <button type="button" className="hmi-icon-btn" aria-label="收起报警浮条" onClick={props.onDismiss}>
          <IconClose size={13} />
        </button>
      </div>
    </div>
  )
}
