import type { WidgetRenderProps } from '../../contracts'
import { formatTagValue, isQualityReliable } from '../../core/quality'
import { booleanValue, numberValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const aligns = ['left', 'center', 'right'] as const

/**
 * 遥测数值框：数值格式化与质量判定统一走 `core/quality.ts`。
 * bad/uncertain 强制显示 `----` 弱化态，绝不回退到过期缓存值。
 */
export default function NumericBox({ props, values }: WidgetRenderProps) {
  const runtime = values.value
  const reliable = runtime !== undefined && isQualityReliable(runtime.quality)
  const display = formatTagValue(runtime, { decimals: numberValue(props, 'decimals', 1) })
  const label = text(props, 'label')
  const unit = text(props, 'unit')

  return (
    <div
      className="hmi-numeric-box"
      data-quality={runtime?.quality ?? 'bad'}
      data-align={oneOf(props, 'align', aligns, 'center')}
      data-compact={booleanValue(props, 'compact', false)}
      title={reliable ? runtime?.id : '通讯中断 / 质量异常'}
    >
      {label && <span className="hmi-numeric-box-label">{label}</span>}
      <span className="hmi-numeric-box-value">
        <span className="hmi-numeric-box-reading">
          <span>{display}</span>
          {unit && <span className="hmi-numeric-box-unit">{unit}</span>}
        </span>
      </span>
    </div>
  )
}
