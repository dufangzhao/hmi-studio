import type { WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { oneOf, text } from '../_shared/props'
import './multi-state-text.css'

export interface MultiStateMapping {
  match: string
  text: string
  tone?: 'neutral' | 'good' | 'warn' | 'alarm' | 'accent'
}

const validTones = ['neutral', 'good', 'warn', 'alarm', 'accent'] as const

function parseMappings(raw: unknown): MultiStateMapping[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      match: item.match === undefined || item.match === null ? '' : String(item.match),
      text: typeof item.text === 'string' ? item.text : '',
      tone: typeof item.tone === 'string' && (validTones as readonly string[]).includes(item.tone)
        ? (item.tone as MultiStateMapping['tone'])
        : 'neutral',
    }))
}

export default function MultiStateText({ props, values }: WidgetRenderProps) {
  const label = text(props, 'label')
  const fallbackText = text(props, 'fallbackText', '未知')
  const align = oneOf(props, 'align', ['left', 'center', 'right'] as const, 'center')
  const mappings = parseMappings(props.mappings)

  const runtime = values.state
  const reliable = runtime !== undefined && isQualityReliable(runtime.quality)

  let display = '----'
  let tone: string = 'unknown'
  if (reliable) {
    const rawStr = String(runtime.value)
    const matched = mappings.find((m) => m.match === rawStr)
    if (matched) {
      display = matched.text || rawStr
      tone = matched.tone ?? 'neutral'
    } else {
      display = fallbackText || '未知'
      tone = 'neutral'
    }
  }

  return (
    <div
      className="hmi-widget hmi-multi-state-text"
      data-align={align}
      data-unknown={!reliable}
      title={reliable ? `${label || runtime?.id}: ${display}` : '通讯中断 / 质量异常'}
    >
      {label && <span className="hmi-multi-state-label">{label}</span>}
      <span className="hmi-multi-state-value" data-tone={tone}>
        {display}
      </span>
    </div>
  )
}
