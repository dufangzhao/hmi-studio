import { useEffect, useState } from 'react'
import type { AppearanceColor } from '../contracts'
import {
  APPEARANCE_COLOR_PRESETS,
  appearanceColorLabel,
  appearanceColorPickerHex,
  isHexAppearanceColor,
  normalizeAppearanceColor,
} from '../core/appearanceColor'
import { SectionHint } from '../components/SectionHint'
import { Tooltip } from '../components/Tooltip'

export interface AppearanceColorFieldProps {
  id: string
  label: string
  hint: string
  value: unknown
  disabled?: boolean
  onChange: (next: AppearanceColor | undefined) => void
}

/**
 * 连线与控件共用的「外观颜色」设置控件：
 * - 上排 7 枚预设工程色卡（首项「自动跟随」+ 6 枚主题语义色）；
 * - 下排原生取色器 + `#RRGGBB` 十六进制输入 + 一键「恢复自动」。
 */
export function AppearanceColorField({
  id,
  label,
  hint,
  value,
  disabled = false,
  onChange,
}: AppearanceColorFieldProps) {
  const normalized = normalizeAppearanceColor(value)
  const activeKey = normalized ?? 'auto'
  const isCustomHex = isHexAppearanceColor(normalized)
  const [hexDraft, setHexDraft] = useState(isCustomHex ? normalized : '')
  const [invalidHex, setInvalidHex] = useState(false)

  useEffect(() => {
    setHexDraft(isCustomHex ? normalized : '')
    setInvalidHex(false)
  }, [isCustomHex, normalized])

  function selectPreset(preset: AppearanceColor) {
    if (disabled) return
    setInvalidHex(false)
    onChange(preset === 'auto' ? undefined : preset)
  }

  function handleHexInput(raw: string) {
    setHexDraft(raw)
    const trimmed = raw.trim()
    if (!trimmed) {
      setInvalidHex(false)
      onChange(undefined)
      return
    }
    const candidate = trimmed.startsWith('#') ? trimmed : `#${trimmed}`
    if (isHexAppearanceColor(candidate)) {
      setInvalidHex(false)
      onChange(candidate.toUpperCase() as AppearanceColor)
    } else {
      setInvalidHex(true)
    }
  }

  function handleHexBlur() {
    if (!invalidHex) return
    setHexDraft(isCustomHex ? normalized : '')
    setInvalidHex(false)
  }

  return (
    <div className="hmi-color-field" data-disabled={disabled ? 'true' : undefined}>
      <div className="hmi-color-field__head">
        <span className="hmi-form__label">
          {label}
          <SectionHint label={label} content={hint} />
        </span>
        <span className="hmi-color-field__value tabular-nums">{appearanceColorLabel(normalized)}</span>
      </div>

      <div className="hmi-color-field__swatches" role="group" aria-label={`${label}预设`}>
        {APPEARANCE_COLOR_PRESETS.map((preset) => {
          const active = activeKey === preset.value
          return (
            <Tooltip key={preset.value} content={preset.label}>
              <button
                type="button"
                className="hmi-color-swatch"
                data-preset={preset.value}
                data-active={active ? 'true' : undefined}
                aria-label={preset.label}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => selectPreset(preset.value)}
              >
                {preset.value === 'auto' ? (
                  <svg className="hmi-color-swatch__auto-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                    <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
                    <path d="M4.2 11.8 L11.8 4.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                  </svg>
                ) : (
                  <span className="hmi-color-swatch__dot" />
                )}
              </button>
            </Tooltip>
          )
        })}
      </div>

      <div className="hmi-color-field__custom">
        <label className="hmi-color-field__picker" title="自定义取色">
          <input
            type="color"
            className="hmi-color-field__native"
            aria-label={`${label}自定义取色`}
            value={appearanceColorPickerHex(normalized)}
            disabled={disabled}
            onChange={(event) => {
              const next = normalizeAppearanceColor(event.target.value)
              setInvalidHex(false)
              onChange(next)
            }}
          />
          <span
            className="hmi-color-field__preview"
            data-custom={isCustomHex ? 'true' : undefined}
            style={{ backgroundColor: isCustomHex ? normalized : appearanceColorPickerHex(normalized) }}
          />
        </label>
        <input
          id={id}
          type="text"
          className="hmi-input hmi-color-field__hex tabular-nums"
          aria-label={`${label}十六进制色值`}
          aria-invalid={invalidHex || undefined}
          placeholder="#RRGGBB"
          maxLength={7}
          value={hexDraft}
          disabled={disabled}
          onChange={(event) => handleHexInput(event.target.value)}
          onBlur={handleHexBlur}
        />
        {normalized !== undefined && (
          <button
            type="button"
            className="hmi-btn hmi-btn--ghost hmi-btn--tiny hmi-color-field__reset"
            disabled={disabled}
            onClick={() => selectPreset('auto')}
          >
            恢复自动
          </button>
        )}
      </div>
    </div>
  )
}
