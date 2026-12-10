import type { WidgetRenderProps } from '../../contracts'
import { SwitchWidget } from '../_shared/SwitchWidget'

export default function DisconnectorQs(props: WidgetRenderProps) {
  return <SwitchWidget {...props} contact="qs" />
}
