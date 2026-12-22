import type { OperationMode, ScreenNode } from '../contracts'
import { isEntryCondition } from './entryConditions'

type OperationNode = Pick<ScreenNode, 'tagBindings' | 'operationMode'>
export function operationMode(node: OperationNode): OperationMode {
  return node.operationMode ?? (Object.keys(node.tagBindings).some(isEntryCondition) ? 'conditional' : 'operate')
}

export function operationRestriction(node: OperationNode): string | undefined {
  const mode = operationMode(node)
  if (mode === 'monitor') return '仅显示状态，已禁用此处的操作'
  if (mode === 'conditional' && !Object.keys(node.tagBindings).some(isEntryCondition))
    return '缺少操作条件，请检查控件配置'
  if (mode !== 'operate' && mode !== 'conditional') return '操作方式无效'
}

export function removeEntryConditions(node: OperationNode) {
  return {
    operationMode: 'operate' as const,
    tagBindings: Object.fromEntries(Object.entries(node.tagBindings).filter(([key]) => !isEntryCondition(key))),
  }
}
