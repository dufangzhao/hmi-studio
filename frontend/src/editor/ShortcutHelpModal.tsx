import { useEffect } from 'react'
import { IconClose, IconKeyboard } from '../app/icons'
import { isOpenSelectTarget } from '../components/selectInteraction'
import './shortcutHelp.css'

export interface ShortcutHelpModalProps {
  open: boolean
  onClose: () => void
}

interface ShortcutRow {
  label: string
  keys: readonly string[]
}

interface ShortcutSection {
  title: string
  rows: readonly ShortcutRow[]
}

function buildSections(modifier: string): readonly ShortcutSection[] {
  return [
    {
      title: '画布与文件',
      rows: [
        { label: '保存画面', keys: [modifier, 'S'] },
        { label: '撤销', keys: [modifier, 'Z'] },
        { label: '重做', keys: [modifier, 'Y'] },
        { label: '适配画布', keys: ['Shift', '1'] },
        { label: '快捷键速查', keys: ['?'] },
      ],
    },
    {
      title: '选区与复制',
      rows: [
        { label: '全选', keys: [modifier, 'A'] },
        { label: '复制 / 剪切 / 粘贴', keys: [modifier, 'C / X / V'] },
        { label: '创建副本', keys: [modifier, 'D'] },
        { label: '模板批量复制', keys: ['Shift', 'D'] },
        { label: '删除选中', keys: ['Delete'] },
        { label: '取消选择 / 关闭弹窗', keys: ['Esc'] },
      ],
    },
    {
      title: '组合与排布',
      rows: [
        { label: '组合选中控件', keys: [modifier, 'G'] },
        { label: '取消组合', keys: [modifier, 'Shift', 'G'] },
      ],
    },
  ]
}

export function ShortcutHelpModal({ open, onClose }: ShortcutHelpModalProps) {
  const modifier = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'

  useEffect(() => {
    if (!open || typeof window === 'undefined') return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (isOpenSelectTarget(event.target)) return
      if (document.querySelector('[role="alertdialog"][aria-modal="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, open])

  if (!open) return null

  const sections = buildSections(modifier)

  return (
    <div
      className="hmi-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="hmi-dialog hmi-shortcuts-modal"
        role="dialog"
        aria-modal="true"
        aria-label="快捷键速查"
      >
        <header className="hmi-dialog__head">
          <span className="hmi-shortcuts__head-icon" aria-hidden="true">
            <IconKeyboard size={16} />
          </span>
          <span className="hmi-dialog__title">快捷键速查</span>
          <span className="hmi-dialog__sub">编辑态画布</span>
          <button
            type="button"
            className="hmi-icon-btn hmi-shortcuts__close"
            aria-label="关闭"
            onClick={onClose}
          >
            <IconClose size={14} />
          </button>
        </header>

        <div className="hmi-dialog__body hmi-shortcuts__body">
          <div className="hmi-shortcuts__grid">
            {sections.map((section) => (
              <section key={section.title} className="hmi-shortcuts__group" aria-label={section.title}>
                <h3 className="hmi-shortcuts__group-title">{section.title}</h3>
                <ul className="hmi-shortcuts__list">
                  {section.rows.map((row) => (
                    <li key={row.label} className="hmi-shortcuts__row">
                      <span className="hmi-shortcuts__label">{row.label}</span>
                      <span className="hmi-shortcuts__keys" aria-label={row.keys.join(' + ')}>
                        {row.keys.map((key, idx) => (
                          <span key={`${key}-${idx}`} className="hmi-shortcuts__key-part">
                            {idx > 0 && <span className="hmi-shortcuts__plus" aria-hidden="true">+</span>}
                            <kbd className="hmi-shortcuts__kbd tabular-nums">{key}</kbd>
                          </span>
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>

        <footer className="hmi-dialog__foot hmi-shortcuts__foot">
          <span className="hmi-muted">仅用于编辑态画布，不触发运行态及设备控制操作。</span>
          <button type="button" className="hmi-btn hmi-btn--primary" onClick={onClose}>
            知道了
          </button>
        </footer>
      </div>
    </div>
  )
}
