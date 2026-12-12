import { useEffect, useMemo, useState } from 'react'
import type { WidgetRenderProps } from '../../contracts'
import { booleanValue, text } from '../_shared/props'
import { readStyle, styleData, toneColor } from '../_shared/style'
import '../_shared/widgets.css'

interface ClockFormats {
  date: Intl.DateTimeFormat | null
  time: Intl.DateTimeFormat
  invalid: boolean
}

function createFormats(timeZone: string, showDate: boolean, showSeconds: boolean, hour12: boolean): ClockFormats {
  const zone = timeZone.trim()
  const dateOptions: Intl.DateTimeFormatOptions = {
    year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
  }
  const timeOptions: Intl.DateTimeFormatOptions = {
    hour: '2-digit', minute: '2-digit',
    ...(showSeconds ? { second: '2-digit' as const } : {}),
    ...(hour12 ? { hour12: true } : { hourCycle: 'h23' as const }),
  }
  try {
    return {
      date: showDate ? new Intl.DateTimeFormat('zh-CN', { ...dateOptions, ...(zone ? { timeZone: zone } : {}) }) : null,
      time: new Intl.DateTimeFormat('zh-CN', { ...timeOptions, ...(zone ? { timeZone: zone } : {}) }),
      invalid: false,
    }
  } catch {
    // 非法 IANA 时区不得让整个画面崩溃：回退本地时间并明确标注。
    return {
      date: showDate ? new Intl.DateTimeFormat('zh-CN', dateOptions) : null,
      time: new Intl.DateTimeFormat('zh-CN', timeOptions),
      invalid: true,
    }
  }
}

/**
 * 时钟：日期 + 时间 + 可选时区，等宽数字。
 * 时区留空按浏览器本地时间；非法时区回退本地并显示明确提示。
 */
export default function ClockDisplay({ props, mode }: WidgetRenderProps) {
  const label = text(props, 'label', '本地时间')
  const timeZone = text(props, 'timeZone')
  const showDate = booleanValue(props, 'showDate', true)
  const showSeconds = booleanValue(props, 'showSeconds', true)
  const hour12 = booleanValue(props, 'hour12', false)
  const style = readStyle(props)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const formats = useMemo(
    () => createFormats(timeZone, showDate, showSeconds, hour12),
    [timeZone, showDate, showSeconds, hour12],
  )
  const dateText = formats.date?.format(now) ?? ''
  const timeText = formats.time.format(now)
  const zoneLabel = timeZone.trim() || '本地'
  const accent = toneColor(style.tone) ?? 'var(--hmi-text-primary)'

  return (
    <div
      className="hmi-widget hmi-clock"
      data-timezone={timeZone.trim() || 'local'}
      data-timezone-invalid={formats.invalid}
      data-run={mode === 'run'}
      {...styleData(style)}
      aria-label={`${label} ${dateText} ${timeText} ${zoneLabel}`.trim()}
      title={formats.invalid ? `时区「${timeZone}」无效，已回退本地时间` : `${zoneLabel} · ${timeText}`}
    >
      <div className="hmi-clock__head">
        <span className="hmi-clock__label">{label}</span>
        <span className="hmi-clock__zone">{zoneLabel}</span>
      </div>
      {showDate && <div className="hmi-clock__date">{dateText}</div>}
      <div className="hmi-clock__time" style={{ color: accent }}>{timeText}</div>
      {formats.invalid && <div className="hmi-clock__warn">时区无效，已回退本地</div>}
    </div>
  )
}
