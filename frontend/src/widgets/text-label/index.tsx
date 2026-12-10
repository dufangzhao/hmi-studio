import type { WidgetRenderProps } from '../../contracts'
import { numberValue, oneOf, text } from '../_shared/props'
import '../_shared/widgets.css'

const weights = ['normal', 'medium', 'bold'] as const
const aligns = ['left', 'center', 'right'] as const
const variants = ['plain', 'badge', 'card'] as const

const weightValue = { normal: 400, medium: 500, bold: 700 } as const

/** 自由文字标注：支持多行、字号/字重/对齐与 plain/badge/card 三种外观。 */
export default function TextLabel({ props, mode }: WidgetRenderProps) {
  const content = text(props, 'text', '文字标注')
  const fontSize = Math.min(48, Math.max(8, numberValue(props, 'fontSize', 14)))

  return (
    <div
      className="hmi-text-label"
      data-variant={oneOf(props, 'variant', variants, 'plain')}
      data-edit={mode === 'edit'}
      style={{
        justifyContent: { left: 'flex-start', center: 'center', right: 'flex-end' }[
          oneOf(props, 'align', aligns, 'center')
        ],
        fontSize: `${fontSize}px`,
        fontWeight: weightValue[oneOf(props, 'fontWeight', weights, 'medium')],
        textAlign: oneOf(props, 'align', aligns, 'center'),
      }}
    >
      {content}
    </div>
  )
}
