import { History } from '@antv/x6'
import type { Edge, Model, ModelEventArgs } from '@antv/x6'
import type { ScreenMetaDraft } from '../app/screenMeta'

export interface ScreenMetaChange {
  prevMeta: ScreenMetaDraft
  nextMeta: ScreenMetaDraft
}

export interface GroupMemberFocusState {
  nodeId: string
  groupId: string
}

export interface SelectionSnapshot {
  ids: string[]
  focus: GroupMemberFocusState | null
}

export interface ScreenHistoryHooks {
  captureFocus: () => GroupMemberFocusState | null
  restore: (selection: SelectionSnapshot) => void
}

export interface DetachedTerminal {
  edgeId: string
  end: 'source' | 'target'
  previous: ReturnType<Edge['getSource']>
}

interface ScreenTransaction extends ScreenMetaChange {
  aiApply: true
  txId: number
  metaChanged: boolean
}

declare module '@antv/x6/lib/model/model' {
  interface ModelEventArgs {
    'hmi:tx': ScreenTransaction & { cell: Model }
    'hmi:detach': { cell: Model; terminals: readonly DetachedTerminal[] }
  }
}

export class ScreenHistory extends History {
  private nextAiTxId = 0
  private savedAiTxId = 0
  private selections = new WeakMap<object, { before: SelectionSnapshot; after: SelectionSnapshot }>()
  private hooks?: ScreenHistoryHooks

  constructor(onMetaChange: (meta: ScreenMetaDraft) => void, hooks?: ScreenHistoryHooks) {
    let nextNodeOrder = 0
    super({
      beforeAddCommand(event, args) {
        if (args && 'options' in args && (args.options?.presentationOnly || args.options?.hmiDetach)) return false
        // History snapshots X6 properties after this hook and skips it during replay.
        // Keep the insertion order outside ScreenNode data and out of separate undo steps.
        if (event === 'cell:added') {
          const { cell } = args as ModelEventArgs['cell:added']
          if (cell.isNode()) cell.setProp('hmiOrder', nextNodeOrder++, { silent: true })
        }
        return true
      },
      afterAddCommand(event, args, command) {
        command.event = event
        command.modelChange = true
        command.options = args ?? undefined
      },
      executeCommand(command, revert) {
        if (command.event === 'hmi:tx') {
          const tx = command.options as ScreenTransaction
          if (tx.metaChanged) onMetaChange(revert ? tx.prevMeta : tx.nextMeta)
        } else if (command.event === 'hmi:detach') {
          const terminals = command.options!.terminals as readonly DetachedTerminal[]
          for (const { edgeId, end, previous } of terminals) {
            const edge = this.model.getCell(edgeId)
            if (edge?.isEdge()) edge.setTerminal(end, revert ? previous : { x: 0, y: 0 })
          }
        }
      },
    })
    this.hooks = hooks
    // X6 strips its built-in events when eventNames is passed to the constructor.
    this.options.eventNames?.push('hmi:tx', 'hmi:detach')
    this.on('undo', ({ cmds }) => this.restoreSelection(this.selections.get(cmds[0])?.before))
    this.on('redo', ({ cmds }) => this.restoreSelection(this.selections.get(cmds[0])?.after))
  }

  // Associate the selection with the existing entry. A click, rejected command
  // or no-op must never create an undo step or discard the redo stack.
  withSelection<T>(execute: () => T): T {
    const current = this.undoStack.at(-1)
    const capture = (): SelectionSnapshot => ({
      ids: this.graph.getSelectedCells().map((cell) => cell.id),
      focus: this.hooks?.captureFocus() ?? null,
    })
    const before = capture()
    const result = execute()
    const entry = this.undoStack.at(-1)
    if (entry && entry !== current) {
      this.selections.set(Array.isArray(entry) ? entry[0] : entry, { before, after: capture() })
    }
    return result
  }

  private restoreSelection(snapshot?: SelectionSnapshot) {
    if (!snapshot) return
    if (this.hooks) this.hooks.restore(snapshot)
    else this.graph.resetSelection(snapshot.ids, { batch: true })
  }

  recordAiApply(change: ScreenMetaChange, metaChanged: boolean) {
    this.model.trigger('hmi:tx', {
      cell: this.model, ...change, metaChanged, aiApply: true, txId: ++this.nextAiTxId,
    })
  }

  getUnsavedAiTxId(): number {
    let newest = this.savedAiTxId
    for (const entry of this.undoStack) {
      for (const command of Array.isArray(entry) ? entry : [entry]) {
        if (command.options?.aiApply === true) newest = Math.max(newest, command.options.txId as number)
      }
    }
    return newest > this.savedAiTxId ? newest : 0
  }

  markAiChangesSaved(txId: number): void {
    this.savedAiTxId = Math.max(this.savedAiTxId, txId)
  }
}
