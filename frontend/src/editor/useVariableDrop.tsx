import { useEffect, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import type { BindingTarget, VariableDropPlan } from '../canvas/variableDrop'
import type { Point } from '../contracts'
import type { EditorShellProps } from './EditorShell'
import { VariableBindingDialog, VariableDropHint } from './VariableBindingUI'
import { VARIABLE_DRAG_MIME } from './variableWidget'
import { readDraggedVariable, readDraggedWidget, WIDGET_DRAG_MIME } from './WidgetLibrary'

export interface VariableDrag {
  inspect(client: Point): VariableDropPlan | undefined
  bind(target: BindingTarget, key: string): void
}

type Pending = { drag: VariableDrag; target: BindingTarget }
type Hint = Pick<VariableDropPlan, 'tone' | 'message'> & { client: Point }

export function useVariableDrop(props: EditorShellProps) {
  const active = useRef<{ id: string; drag: VariableDrag; listeners: AbortController }>()
  const highlight = useRef<Element>()
  const pending = useRef<Pending>()
  const [dialog, setDialog] = useState<Pending>()
  const [hint, setHint] = useState<Hint>()

  function clearHint() {
    highlight.current?.removeAttribute('data-hmi-drop')
    highlight.current = undefined
    setHint(undefined)
  }

  function endDrag() {
    if (!active.current) return
    active.current.listeners.abort()
    active.current = undefined
    props.canvasHost.current?.removeAttribute('data-hmi-variable-drag')
    clearHint()
  }

  function closeDialog() {
    pending.current = undefined
    setDialog(undefined)
  }

  useEffect(() => () => {
    endDrag()
    if (pending.current) closeDialog()
  }, [props.screen, props.tagsMap, props.picking, props.onBeginVariableDrag])

  function onVariableDrag(id: string | null) {
    endDrag()
    if (!id || props.picking || pending.current) return
    const drag = props.onBeginVariableDrag?.(id)
    if (!drag) return
    // Only this library drag can authorize the matching MIME payload at drop.
    // During dragover the browser exposes types, but hides the payload.
    const listeners = new AbortController()
    active.current = { id, drag, listeners }
    props.canvasHost.current?.setAttribute('data-hmi-variable-drag', '')
    const { signal } = listeners
    window.addEventListener('dragstart', endDrag, { capture: true, signal })
    window.addEventListener('dragend', endDrag, { signal })
    window.addEventListener('drop', endDrag, { signal })
    window.addEventListener('blur', endDrag, { signal })
    window.addEventListener('focusin', (event) => {
      if (event.target instanceof Element && event.target.closest('dialog[open], [aria-modal="true"], .hmi-ai-model__panel')) {
        endDrag()
      }
    }, { signal })
    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        endDrag()
      }
    }, { capture: true, signal })
  }

  function preview(event: DragEvent) {
    event.preventDefault()
    const types = Array.from(event.dataTransfer.types)
    if (!props.picking && active.current && types.includes(VARIABLE_DRAG_MIME)) {
      const client = { x: event.clientX, y: event.clientY }
      const plan = active.current.drag.inspect(client)
      if (plan) {
        const { element, tone, message } = plan
        if (highlight.current !== element) highlight.current?.removeAttribute('data-hmi-drop')
        highlight.current = element
        element?.setAttribute('data-hmi-drop', tone)
        setHint((prev) => prev && prev.client.x === client.x && prev.client.y === client.y &&
          prev.tone === tone && prev.message === message ? prev : { client, tone, message })
        // Keep receiving drop even on a rejected node so the reason remains visible.
        event.dataTransfer.dropEffect = 'copy'
        return
      }
    }
    endDrag()
    const widget = !props.picking && !types.includes(VARIABLE_DRAG_MIME) &&
      (types.includes(WIDGET_DRAG_MIME) || types.includes('text/plain'))
    event.dataTransfer.dropEffect = widget ? 'copy' : 'none'
  }

  function onDrop(event: DragEvent) {
    event.preventDefault()
    const client = { x: event.clientX, y: event.clientY }
    const source = active.current
    try {
      if (props.picking || pending.current) return
      if (Array.from(event.dataTransfer.types).includes(VARIABLE_DRAG_MIME)) {
        if (!source || readDraggedVariable(event.dataTransfer) !== source.id) return
        const { drag, id } = source
        const plan = drag.inspect(client)
        if (!plan) return
        if (plan.tone === 'reject') props.onNotify(plan.message, 'warn')
        else if (plan.tone === 'create') props.onAddVariable?.(id, client)
        else if (plan.tone === 'bind') drag.bind(plan.target, plan.target.options[0].key)
        else if (plan.tone === 'choose') {
          pending.current = { drag, target: plan.target }
          setDialog(pending.current)
        }
      } else if (!source) {
        const widgetId = readDraggedWidget(event.dataTransfer)
        if (widgetId) props.onDropWidget(widgetId, client)
      }
    } finally {
      endDrag()
    }
  }

  return {
    onVariableDrag,
    handlers: {
      // Crossing SVG paths can deliver several dragenter events without another dragover.
      onDragEnter: preview, onDragOver: preview, onDrop,
      onDragLeave(event: DragEvent) {
        if (active.current && (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget as Node))) clearHint()
      },
    },
    feedback: <>
      {hint && <VariableDropHint {...hint} />}
      {dialog && <VariableBindingDialog
        widgetName={dialog.target.widgetName} nodeId={dialog.target.cell.id}
        tag={dialog.target.tag} tags={dialog.target.tags} options={dialog.target.options}
        onCancel={() => { if (pending.current === dialog) closeDialog() }}
        onConfirm={(key) => {
          if (pending.current !== dialog) return
          closeDialog()
          dialog.drag.bind(dialog.target, key)
        }}
      />}
    </>,
  }
}
