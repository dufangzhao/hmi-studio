import type { WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const orientations = ['horizontal', 'vertical'] as const
const FALLBACK_OPTIONS = ['远程', '就地'] as const

function optionTexts(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())
}

/**
 * 档位选择显示：分段胶囊高亮当前 `position`。
 *
 * 只做只读呈现；点击档位后的二次确认与写点由 `command-panel` Faceplate 承担，
 * 因此控件本身不挂点击事件，避免与画布激活通道重复打开弹窗。
 */
export default function SelectorSwitch({ props, values }: WidgetRenderProps) {
  const label = text(props, 'label', '档位选择')
  const orientation = oneOf(props, 'orientation', orientations, 'horizontal')
  const parsed = optionTexts(props.options)
  const options = parsed.length > 0 ? parsed : [...FALLBACK_OPTIONS]
  const runtime = values.position
  const reliable = runtime !== undefined && isQualityReliable(runtime.quality)
  const raw = reliable && typeof runtime.value === 'number' && Number.isFinite(runtime.value)
    ? Math.trunc(runtime.value)
    : undefined
  const current = raw !== undefined && raw >= 0 && raw < options.length ? raw : undefined
  const currentText = current === undefined ? '未知' : options[current]

  return (
    <div
      className="hmi-widget hmi-selector" data-orientation={orientation}
      role="group" aria-label={`${label}，当前档位：${currentText}`}
    >
      <span className="hmi-selector-label">{label}</span>
      <span className="hmi-selector-track">
        {options.map((option, index) => (
          <span
            key={`${index}-${option}`} className="hmi-selector-option"
            data-active={index === current} aria-current={index === current ? 'true' : undefined}
          >
            {option}
          </span>
        ))}
        {current === undefined && <span className="hmi-selector-unknown" aria-label="档位未知">?</span>}
      </span>
    </div>
  )
}
