import type { WidgetRenderProps } from '../../contracts'
import { SwitchWidget } from '../_shared/SwitchWidget'

export default function ContactorKm(props: WidgetRenderProps) {
  return <SwitchWidget {...props} contact="km" />
}
