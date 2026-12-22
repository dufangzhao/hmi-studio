import type { TagDefinition, WidgetRenderProps } from '../../contracts'
import { isQualityReliable } from '../../core/quality'
import { isTagsMapUnitsVerified } from '../../core/tagCatalogFreshness'

type Catalog = ReadonlyMap<string, TagDefinition> | undefined
type Inputs = Pick<WidgetRenderProps, 'values' | 'tagsMap' | 'tagBindings' | 'props'>

export function resolveVoltageUnitScale(id: string | undefined, tags: Catalog): number | undefined {
  if (!tags) return 1
  if (!id || !isTagsMapUnitsVerified(tags)) return undefined
  const raw = tags.get(id)?.unit
  const unit = typeof raw === 'string' ? raw.trim().toLowerCase() : undefined
  return unit === 'v' ? 1 : unit === 'kv' ? 1000 : undefined
}

// Wrap the decimal sample before converting back to Number. Subtracting 360
// directly turns 359.9 into -0.10000000000002274, outside an inclusive 0.1° limit.
export function signedPhase(value: number): number {
  if (Math.abs(value) <= 180) return value
  if (Math.abs(value) > Number.MAX_SAFE_INTEGER) return NaN
  const [whole, fraction = ''] = String(Math.abs(value)).split('.')
  const turn = 360n * 10n ** BigInt(fraction.length)
  const wrapped = BigInt(whole + fraction) % turn
  const angle = wrapped > turn / 2n ? wrapped - turn : wrapped
  return Math.sign(value) * Number(`${angle}e-${fraction.length}`)
}

// Move the decimal point without a second rounding at the limit (0.0041 kV = 4.1 V).
function normalizeUnit(value: number, scale: number) {
  if (scale === 1) return value
  const [mantissa, exponent = '0'] = String(value).split('e')
  const converted = Number(`${mantissa}e${Number(exponent) + (scale === 1000 ? 3 : -3)}`)
  return converted === 0 && value !== 0 ? NaN : converted
}

const signals = [
  { slot: 'voltageDiff', label: '压差', unit: 'V', decimals: 2, limitKey: 'voltageTolerance', fallback: 5 },
  { slot: 'frequencyDiff', label: '频差', unit: 'Hz', decimals: 2, limitKey: 'frequencyTolerance', fallback: 0.2 },
  { slot: 'phaseDiff', label: '相差', unit: '°', decimals: 1, limitKey: 'phaseTolerance', fallback: 10 },
] as const
type Signal = (typeof signals)[number]

function scaleFor(slot: Signal['slot'], id: string | undefined, tags: Catalog) {
  if (!tags) return 1 // Standalone renderers supply V, Hz and degrees.
  if (!id) return undefined
  const def = tags.get(id)
  if (def?.id !== id || (def.access !== 'ro' && def.access !== 'rw') ||
      (def.dataType !== 'float32' && def.dataType !== 'float64') || typeof def.unit !== 'string') return undefined
  if (slot === 'voltageDiff') return resolveVoltageUnitScale(id, tags)
  const unit = def.unit.trim()
  if (slot === 'frequencyDiff') return unit === 'mHz' ? 0.001 : /^hz$/i.test(unit) ? 1 : undefined
  return unit === '°' || unit === '度' || unit.toLowerCase() === 'deg' ? 1 : undefined
}

function readSignal(signal: Signal, { values, props, tagsMap, tagBindings }: Inputs, verified: boolean) {
  const { slot, limitKey, fallback, decimals } = signal
  const rawLimit = props[limitKey] === undefined ? fallback : props[limitKey]
  const limit = typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit >= 0 &&
    (slot !== 'phaseDiff' || rawLimit <= 180) ? rawLimit : undefined
  const runtime = values[slot]
  const id = tagBindings ? tagBindings[slot] : runtime?.id
  const scale = scaleFor(slot, id, tagsMap)
  let value: number | undefined
  if (verified && id && runtime?.id === id && isQualityReliable(runtime.quality) && scale !== undefined &&
      typeof runtime.value === 'number' && Number.isFinite(runtime.value)) {
    const raw = runtime.value
    const converted = slot === 'phaseDiff' ? signedPhase(raw) : normalizeUnit(raw, scale)
    if (Number.isFinite(converted)) value = converted
  }
  const issue = !verified ? '单位核验中' : !id ? '未绑定' : scale === undefined ? '单位不符' :
    value === undefined ? '数据未知' : limit === undefined ? '限值无效' : undefined
  const exceeded = value !== undefined && limit !== undefined && Math.abs(value) > limit
  const rounded = value?.toFixed(decimals)
  // Never display an apparently equal value as an unexplained limit violation.
  const digits = exceeded && limit !== undefined && Math.abs(Number(rounded)) <= limit ? String(value) : rounded
  const display = value === undefined ? '----' : (value > 0 ? '+' : '') + digits
  return { ...signal, issue, value, limit, exceeded, display, quality: value === undefined ? 'bad' : runtime?.quality }
}

export function evaluateSync(inputs: Inputs, verified = isTagsMapUnitsVerified(inputs.tagsMap)) {
  const readings = signals.map(signal => readSignal(signal, inputs, verified))
  const exceeded = readings.filter(r => r.exceeded).map(r => r.label)
  const invalid = readings.find(r => r.issue)
  const state = invalid ? 'unknown' : exceeded.length ? 'out-of-sync' : 'in-sync'
  const label = invalid ? '数据未知' : exceeded.length ? '不同期' : '差值达标'
  const { tagBindings, values, tagsMap } = inputs
  const wired = Object.hasOwn(tagBindings ?? {}, 'permissive') || Object.hasOwn(values, 'permissive')
  const signal = values.permissive
  const id = tagBindings ? tagBindings.permissive : signal?.id
  const def = id ? tagsMap?.get(id) : undefined
  const validPermission = verified && !!id && signal?.id === id && isQualityReliable(signal.quality) &&
    typeof signal.value === 'boolean' && (!tagsMap ||
      (def?.id === id && def.dataType === 'bool' && (def.access === 'ro' || def.access === 'rw')))
  const permit = !wired ? 'unbound' : !validPermission ? 'unknown' : signal.value ? 'granted' : 'denied'
  const conflict = permit === 'granted' && exceeded.length > 0
  const permissionText = permit === 'unbound' ? '未接入' : permit === 'unknown' ? '未知' :
    permit === 'denied' ? '未给出' : conflict ? '已给出 · 与测量冲突' :
      invalid ? '已给出 · 测量未知' : '已给出'
  return { readings, state, label, permit, conflict, permissionText, exceeded }
}
