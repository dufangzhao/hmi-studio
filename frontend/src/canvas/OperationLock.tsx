import type { ControlCatalog, ScreenNode } from '../contracts'
import { roleAllows } from '../contracts'
import { IconLock } from '../app/icons'
import { operationRestriction } from '../core/operationMode'
import { useControlChecks } from '../faceplates/ControlConditions'
import type { ControlChecks } from '../faceplates/ControlConditions'
import { useAuth } from '../services/authStore'
import { useConnectionStatus } from '../services/realtimeStore'

export function blockedActions(policy: ControlChecks): string[] {
  const reasons: string[] = []
  for (const [slot, name] of [['cmdClose', '合闸'], ['cmdOpen', '分闸'], ['cmd', '操作']] as const) {
    const row = policy[slot]
    if (!row?.reason) continue
    const details = row.checks.filter(c => c.state !== 'met').map(c => c.label + ' · ' + c.detail)
    reasons.push(`${name}受限　${details.join('，') || row.reason}`)
  }
  return reasons
}

// Only report restrictions. The device drawing continues to follow actual feedback.
export function OperationLock({node, catalog, readonly}: {
  node: ScreenNode; catalog?: ControlCatalog; readonly?: boolean
}) {
  const auth = useAuth()
  const status = useConnectionStatus()
  const policy = useControlChecks(node.tagBindings, catalog, auth.user?.role)
  const reason = operationRestriction(node) ??
    (readonly ? '当前画面只读' :
      status !== 'connected' ? '连接中断，操作已锁定' :
      !auth.ready || !auth.authenticated || auth.sessionExpired || !roleAllows(auth.user?.role, 'operator')
        ? '需要操作员或更高权限' : blockedActions(policy).join('\n'))
  if (!reason) return null
  return <span className="hmi-operation-lock" role="img" title={reason} aria-label={reason}
    data-monitor={node.operationMode === 'monitor'}>
    <IconLock size={12}/>
  </span>
}
