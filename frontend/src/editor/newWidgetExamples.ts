/**
 * 新建控件时的中性示例属性。
 *
 * 只在新建节点时调用，用一条可编辑的中性示例替换具体业务预置列表；
 * 已有工程、旧配置以及控件清单中的历史默认值保持不变，避免旧画面渲染漂移。
 */
export const EXAMPLE_SUFFIX = '（示例）'

function neutralText(current: unknown, legacy: string, neutral: string): string {
  if (current === undefined || current === null || current === legacy) return neutral
  return String(current)
}

export function newWidgetExamples(
  widgetType: string,
  props: Record<string, unknown>,
): Record<string, unknown> {
  const base: Record<string, unknown> = { ...props }
  switch (widgetType) {
    case 'breaker-qf':
    case 'contactor-km':
    case 'disconnector-qs':
    case 'load-switch-ql':
    case 'earth-switch':
    case 'cable-head':
    case 'fuse':
    case 'generator':
    case 'motor':
    case 'surge-arrester':
    case 'thermal-relay':
    case 'transformer-2w':
      // 只在新建时把位号挪到侧面，给竖向接线和端口留出位置。
      if (base.labelPosition === (widgetType === 'thermal-relay' ? 'bottom' : 'top')) base.labelPosition = 'right'
      return base
    case 'status-badge':
      return { ...base, onText: '状态 A（示例）', offText: '状态 B（示例）' }
    case 'analog-gauge':
      return { ...base, label: '测量值（示例）', unit: '', zones: [{ from: base.min, to: base.max, color: 'good' }] }
    case 'bar-gauge':
    case 'trend-sparkline':
      return { ...base, label: '测量值（示例）', unit: '' }
    case 'numeric-input':
      return { ...base, label: '设定值（示例）', unit: '' }
    case 'push-button':
      return { ...base, label: '操作（示例）' }
    case 'flow-arrow':
      return { ...base, unit: '' }
    case 'telemetry-card':
      return {
        ...base,
        title: neutralText(base.title, '1# 风机', `监测卡${EXAMPLE_SUFFIX}`),
        rows: [{
          key: 'row1',
          label: `参数 1${EXAMPLE_SUFFIX}`,
          unit: '',
          decimals: 1,
          format: 'decimal',
          valueTone: 'auto',
        }],
      }
    case 'telemetry-table':
      return {
        ...base,
        title: neutralText(base.title, '三相电参量监测', `监测表${EXAMPLE_SUFFIX}`),
        rowHeaderTitle: neutralText(base.rowHeaderTitle, '相别', '项目'),
        rows: [{ label: `行 1${EXAMPLE_SUFFIX}` }],
        columns: [{
          title: `列 1${EXAMPLE_SUFFIX}`,
          unit: '',
          decimals: 2,
          align: 'right',
          format: 'decimal',
        }],
      }
    case 'led-matrix':
      return {
        ...base,
        title: neutralText(base.title, '故障与保护信号', `状态灯阵${EXAMPLE_SUFFIX}`),
        items: [{
          key: 'led1',
          label: `指示灯 1${EXAMPLE_SUFFIX}`,
          onTone: 'good',
          offTone: 'off',
          invert: false,
        }],
      }
    case 'multi-state-text':
      return {
        ...base,
        label: neutralText(base.label, '运行状态', `状态${EXAMPLE_SUFFIX}`),
        mappings: [{ match: '0', text: `状态 1${EXAMPLE_SUFFIX}`, tone: 'neutral' }],
      }
    case 'trend-panel':
      return {
        ...base,
        title: neutralText(base.title, '实时趋势监测', `趋势图${EXAMPLE_SUFFIX}`),
        series: [{ key: 'series1', label: `曲线 1${EXAMPLE_SUFFIX}`, unit: '', tone: 'accent' }],
      }
    case 'selector-switch':
      return {
        ...base,
        label: neutralText(base.label, '档位选择', `档位选择${EXAMPLE_SUFFIX}`),
        options: [`档位 1${EXAMPLE_SUFFIX}`],
      }
    default:
      return base
  }
}
