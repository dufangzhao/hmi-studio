import type { RefObject } from 'react'
import { IconClose, IconUpload } from '../app/icons'

export interface ZipFilePickerOptions {
  inputRef: RefObject<HTMLInputElement>
  file: File | null
  ariaLabel: string
  accept?: string
  placeholder?: string
  disabled?: boolean
  compact?: boolean
  className?: string
  onChange: (file: File | null) => void
  onClear?: () => void
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

/**
 * 主题化文件选择控件（纯 JSX 辅助函数，保持 `<input type="file">` 位于调用方元素树内，
 * 避免额外组件壳阻断单元测试查找与键盘/无障碍语义）。
 */
export function renderZipFilePicker({
  inputRef,
  file,
  ariaLabel,
  accept = '.zip,application/zip',
  placeholder = '未选择 .zip 文件',
  disabled = false,
  compact = false,
  className,
  onChange,
  onClear,
}: ZipFilePickerOptions) {
  const classes = [
    'hmi-file-picker',
    compact ? 'hmi-file-picker--compact' : '',
    className ?? '',
  ].filter(Boolean).join(' ')

  return (
    <div
      className={classes}
      data-has-file={file ? 'true' : undefined}
      data-disabled={disabled ? 'true' : undefined}
      onDragOver={(event) => {
        if (disabled) return
        event.preventDefault()
        event.currentTarget.dataset.dragging = 'true'
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        delete event.currentTarget.dataset.dragging
      }}
      onDrop={(event) => {
        event.preventDefault()
        delete event.currentTarget.dataset.dragging
        if (disabled) return
        const dropped = event.dataTransfer.files?.[0] ?? null
        if (dropped) onChange(dropped)
      }}
    >
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        aria-label={ariaLabel}
        className="hmi-file-picker__input"
        disabled={disabled}
        onChange={(event) => onChange(event.target.files?.[0] ?? null)}
      />
      <span className="hmi-file-picker__trigger" aria-hidden="true">
        <IconUpload size={compact ? 12 : 13} />
        <span>{file ? '更换文件' : '选择文件'}</span>
      </span>
      <span
        className="hmi-file-picker__name"
        data-placeholder={!file ? 'true' : undefined}
        title={file ? file.name : placeholder}
      >
        {file ? file.name : placeholder}
      </span>
      {file && !compact && (
        <span className="hmi-file-picker__size tabular-nums" aria-hidden="true">
          {formatFileSize(file.size)}
        </span>
      )}
      {file && !disabled && (
        <button
          type="button"
          className="hmi-icon-btn hmi-file-picker__clear"
          aria-label="清除已选文件"
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            if (inputRef.current) inputRef.current.value = ''
            if (onClear) onClear()
            else onChange(null)
          }}
        >
          <IconClose size={12} />
        </button>
      )}
    </div>
  )
}
