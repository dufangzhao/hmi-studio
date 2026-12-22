import { entryConditions } from '../core/entryConditions'
import { useMemo } from 'react'
import type { ControlCatalog, DeviceDefinition, HmiRole, TagDefinition, TagRuntimeValue } from '../contracts'
import { roleAllows } from '../contracts'
import { isQualityReliable } from '../core/quality'
import { useTagsMapUnitsVerified } from '../core/tagCatalogFreshness'
import { useTagValues } from '../services/realtimeStore'
import { roleLabel } from '../panels/format'
import { IconCheck, IconLock, IconWarning } from '../app/icons'
import './controlConditions.css'

export function controlCatalog(tags: ControlCatalog['tags'], definitions: readonly TagDefinition[],
  devices: readonly DeviceDefinition[], live: boolean, screenInterlocks?: Record<string, string[]>, verified = true,
  entryProtectedCommands?: string[], screens?: readonly {id: string; title: string}[],
  equipment?: readonly {id: string; name: string}[]): ControlCatalog {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const t of definitions) {
    if (seen.has(t.id)) duplicates.add(t.id)
    seen.add(t.id)
  }
  return { tags, devices, live, duplicates, entryProtectedCommands: new Set(entryProtectedCommands),
    equipmentNames: new Map(equipment?.map(e => [e.id, e.name])),
    screenNames: new Map(screens?.map(s => [s.id, s.title])),
    screenBlocks: new Map(Object.entries(screenInterlocks ?? {})), verified }
}

type Check = { label: string; detail: string; id?: string; state: 'met' | 'blocked' | 'unknown' }
type ActionCheck = { checks: Check[]; reason?: string }
const commandSlots = ['cmd', 'cmdClose', 'cmdOpen'] as const
export type ControlChecks = Partial<Record<typeof commandSlots[number], ActionCheck>>

/** These are display-side checks. The server independently resolves all saved references at dispatch. */
export function checkCommand(id: string, catalog: ControlCatalog, role: HmiRole | undefined,
  sample: (id: string) => TagRuntimeValue | undefined, verified: boolean, local = entryConditions({})): ActionCheck {
  const checks: Check[] = []
  const tag = catalog.tags.get(id)
  const enabled = (deviceId: string) => {
    const sources = catalog.devices.filter(d => d.id === deviceId)
    return sources.length === 1 && sources[0].enabled ? sources[0] : undefined
  }
  if (!verified || !catalog.verified || !tag || catalog.duplicates.has(id) || tag.access === 'ro' || !enabled(tag.deviceId)) {
    const detail = !verified || !catalog.verified ? '条件未核验，请等待或刷新' : '变量或数据源不可用'
    return { reason: detail, checks: [{ id, label: '写入条件', detail, state: 'unknown' }] }
  }
  const permits = new Set([...(tag.permissives ?? []), ...local.permits])
  const blocks = new Set([...(tag.interlocks ?? []), ...(catalog.screenBlocks.get(id) ?? []), ...local.blocks])
  if (tag.minWriteRole || permits.size || blocks.size) {
    const minimum = tag.minWriteRole ?? 'operator'
    checks.push({ label: '最低权限', detail: roleLabel(minimum), state: roleAllows(role, minimum) ? 'met' : 'blocked' })
  }
  // Conditions from different screens can have the same display name.
  const labels = new Set<string>()
  const ambiguous = new Set<string>()
  for (const key of new Set([...permits, ...blocks])) {
    const label = catalog.tags.get(key)?.name || key
    if (labels.has(label)) ambiguous.add(label)
    labels.add(label)
  }
  for (const required of [true, false]) {
    for (const key of required ? permits : blocks) {
      const gate = catalog.tags.get(key)
      const device = gate && enabled(gate.deviceId)
      const reading = sample(key)
      const scoped = (required ? local.permits : local.blocks).includes(key)
      const valid = gate && device && (!scoped || gate.access === 'ro') && key !== id && !catalog.duplicates.has(key) &&
        gate.dataType === 'bool' && gate.access !== 'wo' && (!required || gate.access === 'ro') &&
        reading?.id === key && typeof reading.value === 'boolean' &&
        (catalog.live
          ? (device.protocol === 'modbus-tcp' || device.protocol === 'beckhoff-ads') && reading.quality === 'good'
          : (!(required || scoped) || device.protocol === 'simulator') && isQualityReliable(reading.quality))
      const met = valid && reading?.value === required
      const label = gate?.name || key
      checks.push({
        id: key, label: ambiguous.has(label) && label !== key ? `${label}（${key}）` : label,
        state: !valid ? 'unknown' : met ? 'met' : 'blocked',
        detail: (scoped ? '本控件 · ' : '') + (!valid ? '信号未知' : required ? (met ? '已许可' : '未许可') : (met ? '未动作' : '已闭锁')),
      })
    }
  }
  const first = checks.find(c => c.state !== 'met')
  return { checks, reason: first ? `${first.label} · ${first.detail}` : undefined }
}

export function useControlChecks(bindings: Readonly<Record<string, string>>, catalog: ControlCatalog | undefined,
  role: HmiRole | undefined): ControlChecks {
  const verified = useTagsMapUnitsVerified(catalog?.tags)
  const local = useMemo(() => entryConditions(bindings), [bindings])
  const inputs = useMemo(() => {
    const ids = new Set<string>([...local.permits, ...local.blocks])
    for (const slot of commandSlots) {
      const tag = catalog?.tags.get(bindings[slot])
      for (const key of tag?.permissives ?? []) ids.add(key)
      for (const key of tag?.interlocks ?? []) ids.add(key)
      for (const key of catalog?.screenBlocks.get(bindings[slot]) ?? []) ids.add(key)
    }
    return Object.fromEntries([...ids].map(id => [id, id]))
  }, [bindings, catalog, local])
  const values = useTagValues(inputs)
  const result: ControlChecks = {}
  if (catalog) for (const slot of commandSlots) {
    const id = bindings[slot]
    if (id) result[slot] = checkCommand(id, catalog, role, key => values[key], verified, local)
  }
  return result
}

export function ControlConditions({ policy, close = '合闸', open = '分闸' }: {
  policy: ControlChecks; close?: string; open?: string
}) {
  if (!commandSlots.some(slot => policy[slot]?.checks.length)) return null
  return <div className="hmi-conditions" aria-label="操作条件" aria-live="polite">
    {commandSlots.map(slot => {
      const row = policy[slot]
      if (!row?.checks.length) return null
      return <div key={slot} className="hmi-conditions__row" data-slot={slot} data-blocked={!!row.reason}>
        <strong>{slot === 'cmdClose' ? close : slot === 'cmdOpen' ? open : '操作'}
          {row.reason && <small>受限</small>}
        </strong>
        <div className="hmi-conditions__items">
          {row.checks.map(({ label, detail, state, id }, index) => {
            const Icon = state === 'met' ? IconCheck : state === 'unknown' ? IconWarning : IconLock
            return <span key={index} className="hmi-conditions__item" data-state={state} title={id}>
              <Icon size={12} />{label} · {detail}
            </span>
          })}
        </div>
      </div>
    })}
  </div>
}
