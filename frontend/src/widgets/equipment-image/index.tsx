import type { WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { EquipmentView } from '../_shared/EquipmentView'
import { readEquipmentOverlays } from '../_shared/equipmentFigure'
import { text } from '../_shared/props'
import '../_shared/widgets.css'

/**
 * 通用实物图容器：设备图等比 contain 在独立媒体区，读数/状态灯与名称规格分区显示。
 * 未配置图片、路径非法或加载失败时退化为工业设备占位框，不影响画面其余部分。
 * 端口短引线只读取画布传入的 `visiblePorts`，缺省时不画。
 */
export default function EquipmentImage({
  props, values, topology, visiblePorts, portLeads, width, height, mode,
}: WidgetRenderProps) {
  // 质量异常时不把「故障」当成确定结论，避免操作员据坏质量误判停机。
  const faultValue = values.fault
  const fault = faultValue !== undefined && isQualityReliable(faultValue.quality) && faultValue.value === true

  return (
    <EquipmentView
      width={width}
      height={height}
      mode={mode}
      rootClassName="hmi-equipment-image"
      props={props}
      label={text(props, 'label', '设备')}
      subtitle={text(props, 'subtitle')}
      src={text(props, 'src')}
      emptyText="未绑定设备图"
      failedText="设备图加载失败"
      overlays={readEquipmentOverlays(props)}
      values={values}
      topology={topology}
      visiblePorts={visiblePorts}
      portLeads={portLeads}
      fault={fault}
    />
  )
}
