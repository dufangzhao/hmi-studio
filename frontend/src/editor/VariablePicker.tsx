import { cloneElement, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement, SelectHTMLAttributes } from 'react'
import { createPortal } from 'react-dom'
import type { TagDefinition } from '../contracts'
import { IconCheck, IconSearch } from '../app/icons'
import './variablePicker.css'

const useMenuLayout = typeof document === 'undefined' ? useEffect : useLayoutEffect

export function filterVariables(tags: readonly TagDefinition[], query: string) {
  const words = query.trim().toLowerCase().split(/\s+/u).filter(Boolean)
  if (!words.length) return tags
  return tags.filter(t => {
    const haystack = [t.name, t.id, t.group, t.deviceId, t.unit].join(' ').toLowerCase()
    return words.every(word => haystack.includes(word))
  })
}

// Retain the native form value and accessibility fallback. Search only within
// the options accepted by this slot, never the unrestricted project catalog.
export function VariablePicker({ children, options, onPick }: {
  children: ReactElement<SelectHTMLAttributes<HTMLSelectElement>>
  options: readonly TagDefinition[]
  onPick: (id: string | null) => void
}) {
  const [anchor, setAnchor] = useState<HTMLSelectElement | null>(null)
  const menu = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const id = useId()
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const { disabled, value } = children.props
  const visible = !!anchor && !disabled
  const matches = useMemo(() => filterVariables(options, query), [options, query])
  const clear = !!value && !query.trim()
  const count = matches.length + Number(clear)
  const index = Math.max(0, Math.min(count - 1, cursor))
  const close = () => { setAnchor(null); anchor?.focus({ preventScroll: true }) }
  function open(element: HTMLSelectElement, text = '') {
    if (element.disabled) return
    setCursor(!text && value ? Math.max(0, options.findIndex(tag => tag.id === value) + 1) : 0)
    setQuery(text)
    setAnchor(element)
  }
  function choose(i: number) {
    if (i < 0 || i >= count || disabled) return
    const picked = clear && i === 0 ? null : matches[i - Number(clear)].id
    close()
    if (picked !== (value || null)) onPick(picked)
  }
  useMenuLayout(() => {
    const el = menu.current
    if (!anchor || !el || disabled) { if (anchor) setAnchor(null); return }
    const place = () => {
      const rect = anchor.getBoundingClientRect()
      const width = Math.min(innerWidth - 16, Math.max(282, rect.width))
      const below = innerHeight - rect.bottom - 12
      const above = rect.top - 12
      const up = below < 264 && above > below
      Object.assign(el.style, {
        width: width + 'px', left: Math.max(8, Math.min(rect.left, innerWidth - width - 8)) + 'px',
        height: Math.min(355, 52 + 44 * Math.max(1, options.length + Number(!!value)), Math.max(100, up ? above : below)) + 'px',
        top: up ? 'auto' : rect.bottom + 4 + 'px', bottom: up ? innerHeight - rect.top + 4 + 'px' : 'auto',
      })
    }
    const outside = (event: Event) => {
      if (event.target instanceof Node && !el.contains(event.target) && event.target !== anchor) setAnchor(null)
    }
    place()
    input.current?.focus({ preventScroll: true })
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    return () => {
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
    }
  }, [anchor, disabled, options.length, value])
  useMenuLayout(() => {
    if (visible) menu.current?.querySelector('[data-cursor="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [visible, index, query])
  return <>
    {cloneElement(children, {
      title: '打开后搜索变量',
      'aria-expanded': visible,
      'aria-controls': visible ? id : undefined,
      onMouseDown: e => { if (e.button === 0) { e.preventDefault(); if (visible) close(); else open(e.currentTarget) } },
      onKeyDown: e => {
        if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey) return
        if (['Enter', ' ', 'ArrowDown', 'ArrowUp', 'F4'].includes(e.key) || e.key.length === 1) {
          e.preventDefault()
          e.stopPropagation()
          open(e.currentTarget, e.key.length === 1 ? e.key.trim() : '')
        }
      },
    })}
    {visible && createPortal(
      <div className="hmi-var-picker" ref={menu} onMouseDown={e => e.stopPropagation()}>
        <label><IconSearch size={14}/>
          <input ref={input} role="combobox" aria-expanded="true" aria-controls={id}
            aria-label="搜索可绑定变量" aria-autocomplete="list"
            aria-activedescendant={count ? id + '-' + index : undefined}
            placeholder="名称、编号、分组或数据源" value={query} onChange={e => { setQuery(e.target.value); setCursor(0) }}
            onKeyDown={e => {
              e.stopPropagation()
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Tab') { close(); return }
              if (e.key === 'Escape') close()
              else if (e.key === 'ArrowDown') setCursor((index + 1) % (count || 1))
              else if (e.key === 'ArrowUp') setCursor((index + count - 1) % (count || 1))
              else if (e.key === 'Enter') choose(index)
              else return
              e.preventDefault()
            }}/>
          <span>{matches.length}</span>
        </label>
        <div role="listbox" id={id} aria-label={children.props['aria-label'] + '候选项'}>
          {clear && <div role="option" aria-selected="false" data-cursor={index === 0} id={id+'-0'}
            onMouseDown={e => e.preventDefault()} onClick={() => choose(0)}>解除绑定</div>}
          {matches.map((tag, n) => {
            const i = n + Number(clear)
            return <div key={tag.id} role="option" id={id + '-' + i} data-cursor={index === i}
              aria-selected={tag.id === value} title={[tag.deviceId, tag.group, tag.unit].filter(Boolean).join(' · ')}
              onMouseDown={e => e.preventDefault()} onClick={() => choose(i)}>
              <span>{tag.name}<small>{tag.id}</small></span>{tag.id === value && <IconCheck size={14}/>}
            </div>
          })}
          {!count && <p role="status">没有匹配的可用变量</p>}
        </div>
      </div>, document.body)}
  </>
}
