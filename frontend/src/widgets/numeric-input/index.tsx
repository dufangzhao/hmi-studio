import type { WidgetRenderProps } from '../../contracts'
import { formatTagValue, isQualityReliable } from '../../core/quality'
import { numberValue, text } from '../_shared/props'
import { readStyle, styleData, toneColor } from '../_shared/style'
import '../_shared/widgets.css'

/**
 * 数值设定控件。
 *
 * 画布只在运行态通过 `data-faceplate` 打开命令面板；控件本身不挂 onClick，
 * 避免与画布激活通道重复触发。当前值只做只读展示，坏质量或缺失时显示 `----`，
 * 绝不用缓存值或默认值冒充实时读数。
 */
export default function NumericInput({ props, values, mode }: WidgetRenderProps) {
  const label = text(props, 'label', '功率设定')
  const unit = text(props, 'unit')
  const decimals = Math.min(6, Math.max(0, Math.round(numberValue(props, 'decimals', 1))))
  const style = readStyle(props)

  const bound = Object.hasOwn(values, 'value')
  const runtime = values.value
  const reliable = runtime !== undefined && isQualityReliable(runtime.quality)
  const numeric = reliable && typeof runtime.value === 'number' && Number.isFinite(runtime.value)
  const display = numeric
    ? formatTagValue(runtime, { decimals })
    : bound ? '----' : '未绑定'
  const state = !bound ? 'unbound' : !reliable || !numeric ? 'unknown' : 'ready'
  const accent = state === 'unknown' ? 'var(--hmi-unknown)' : toneColor(style.tone) ?? 'var(--hmi-border)'
  const statusText = numeric ? `当前值 ${display}${unit ? ` ${unit}` : ''}` : state === 'unbound' ? '未绑定当前值' : '当前值不可信'

  return (
    <div
      className="hmi-widget hmi-numeric-input"
      data-state={state}
      data-quality={runtime?.quality ?? 'bad'}
      data-run={mode === 'run'}
      {...styleData(style)}
      style={{ borderColor: accent }}
      aria-label={`${label}，${statusText}`}
      title={runtime?.id ? `${runtime.id} · ${runtime.quality}` : statusText}
    >
      <span className="hmi-numeric-input__label">{label}</span>
      <span className="hmi-numeric-input__value">
        {display}
        {numeric && unit && <em>{unit}</em>}
      </span>
      {mode === 'run' && <span className="hmi-numeric-input__hint" aria-hidden="true">设定</span>}
    </div>
  )
}
