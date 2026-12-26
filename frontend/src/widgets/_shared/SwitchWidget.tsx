import type { TagRuntimeValue, WidgetRenderProps } from '../../contracts'
import { isInterlockActive, isQualityReliable } from '../../core/quality'
import { isUnreliable } from './electrical'
import { labelStyle } from './labelStyle'
import { booleanValue, oneOf, text } from './props'
import { SwitchSymbol } from './SwitchSymbol'
import type { ContactType, SwitchContact, SwitchSymbolStyle } from './SwitchSymbol'
import './widgets.css'

const labelPositions = ['top', 'left', 'right', 'bottom'] as const
const roleHints = ['normal', 'short-circuit'] as const
const contactTypes: readonly ContactType[] = ['no', 'nc']
const symbolStyles: readonly SwitchSymbolStyle[] = ['iec', 'circled']

function reliableBool(sample: TagRuntimeValue | undefined, expectedId?: string): boolean | undefined {
  if (!sample) return undefined
  if (expectedId && sample.id !== expectedId) return undefined
  if (!isQualityReliable(sample.quality) || typeof sample.value !== 'boolean') return undefined
  return sample.value
}

export interface SwitchWidgetProps extends WidgetRenderProps {
  contact: SwitchContact
}

/**
 * 四类一次开关（QF / QS / KM / QL）共用的受控视图。
 *
 * 点击打开 Faceplate 完全交给画布 `.hmi-widget-host[data-faceplate]`，
 * 控件自身不挂 click，避免与画布激活逻辑重复触发一次弹窗。
 */
export function SwitchWidget({ contact, width, height, props, values, topology, mode, tagBindings }: SwitchWidgetProps) {
  const status = values.status
  const label = text(props, 'label')
  const showLabel = booleanValue(props, 'showLabel', true)
  const position = oneOf(props, 'labelPosition', labelPositions, 'top')
  const roleHint = contact === 'km' ? oneOf(props, 'roleHint', roleHints, 'normal') : 'normal'
  const contactType = oneOf(props, 'contactType', contactTypes, 'no')
  const symbolStyle = oneOf(props, 'symbolStyle', symbolStyles, 'circled')
  const drawout = contact === 'qf' && booleanValue(props, 'drawout', false)
  const statusVal = reliableBool(status, tagBindings?.status)
  const conflictBound = contact === 'km' && (Boolean(tagBindings?.conflict) || Object.hasOwn(values, 'conflict'))
  const peerBound = contact === 'km' && (Boolean(tagBindings?.conflictPeer) || Object.hasOwn(values, 'conflictPeer'))
  const conflictVal = conflictBound ? reliableBool(values.conflict, tagBindings?.conflict) : undefined
  const peerVal = peerBound ? reliableBool(values.conflictPeer, tagBindings?.conflictPeer) : undefined
  const conflict = contact === 'km' && (conflictVal === true || (statusVal === true && peerVal === true))
  const interlockUnknown = contact === 'km' && !conflict && (
    (conflictBound && conflictVal === undefined) ||
    (peerBound && (peerVal === undefined || (peerVal === true && statusVal === undefined)))
  )
  const interlock = isInterlockActive(values.interlock, Object.hasOwn(values, 'interlock'))
  // 质量异常导致的保守联锁不能复用正常文案，必须让操作员看出「联锁本身不可信」。
  const interlockText = isUnreliable(values.interlock)
    ? '联锁异常'
    : text(props, 'interlockText', '禁止并网')

  // A new draft is not part of the server topology yet. Preview only the
  // measured position. Run mode still needs the saved topology.
  const closed = isUnreliable(status) || typeof status?.value !== 'boolean' ||
    (tagBindings && tagBindings.status !== status.id) || (mode === 'run' && topology.state === 'unknown')
    ? undefined
    : status?.value === true

  return (
    <div
      className="hmi-widget hmi-switch"
      data-run={mode === 'run'}
      data-edit={mode === 'edit' ? 'true' : undefined}
      data-contact-type={contactType}
      data-symbol-style={symbolStyle}
      data-conflict={conflict ? 'true' : undefined}
      data-interlock-unknown={interlockUnknown ? 'true' : undefined}
      data-role-hint={roleHint !== 'normal' ? roleHint : undefined}
    >
      <SwitchSymbol
        width={width}
        height={height}
        contact={contact}
        closed={closed}
        contactType={contactType}
        symbolStyle={symbolStyle}
        drawout={drawout}
        conflict={conflict}
        topState={topology.ports.top ?? topology.state}
        bottomState={topology.ports.bottom ?? topology.state}
        nodeState={topology.state}
        run={mode === 'run'}
      />
      {showLabel && label && <span
        className="hmi-switch-label"
        data-position={position}
        data-label-key="label"
        style={labelStyle(props, 'label')}
      >{label}</span>}
      {roleHint === 'short-circuit' && (
        <span className="hmi-symbol-caption hmi-switch-role" data-role="short-circuit">短路</span>
      )}
      {conflict && (
        <span className="hmi-symbol-badge" data-tone="alarm">互斥冲突</span>
      )}
      {interlockUnknown && !conflict && (
        <span className="hmi-symbol-badge" data-tone="unknown">互锁未知</span>
      )}
      {interlock && !conflict && <span className="hmi-interlock-badge" title={interlockText}>
        <svg width={10} height={10} viewBox="0 0 10 10" aria-hidden="true" focusable="false">
          <circle cx={5} cy={5} r={4} fill="none" stroke="currentColor" strokeWidth={1.5} />
          <line x1={2} y1={8} x2={8} y2={2} stroke="currentColor" strokeWidth={1.5} />
        </svg>
        {interlockText}
      </span>}
    </div>
  )
}
