import { History } from '@antv/x6'
import type { Edge, Model } from '@antv/x6'
import type { ScreenMetaDraft } from '../app/screenMeta'

export interface ScreenMetaChange {
  prevMeta: ScreenMetaDraft
  nextMeta: ScreenMetaDraft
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

  constructor(onMetaChange: (meta: ScreenMetaDraft) => void) {
    super({
      beforeAddCommand: (_event, args) => !(args && 'options' in args &&
        (args.options?.presentationOnly || args.options?.hmiDetach)),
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
    // X6 strips its built-in events when eventNames is passed to the constructor.
    this.options.eventNames?.push('hmi:tx', 'hmi:detach')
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
