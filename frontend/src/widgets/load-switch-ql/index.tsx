import type { WidgetRenderProps } from '../../contracts'
import { SwitchWidget } from '../_shared/SwitchWidget'

export default function LoadSwitchQl(props: WidgetRenderProps) {
  return <SwitchWidget {...props} contact="ql" />
}
