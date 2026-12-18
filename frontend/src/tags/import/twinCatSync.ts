import type { AdsAddress, AdsSymbolNode, TagDefinition, TagsJson, TagSourceMeta, TwinCatSnapshot } from '../../contracts'
import { adsPathKey as keyOf, canonicalJson, isBlankTagId, trimBlankText } from '../tagDraft'
import { mapAdsRawTypeToHmi } from '../tagType'
import { adsTypeKey } from '../tagValidation'

export interface SyncOptions {
  deviceId: string
  previousDeviceId?: string
  defaultGroup?: string
  selectedPaths: readonly string[]
  renames?: readonly { tagId: string, symbolPath: string }[]
  markMissingIds?: readonly string[]
  now?: string
}

export interface SyncRow {
  status: 'new' | 'unchanged' | 'updated' | 'missing' | 'unknown' | 'conflict' | 'unsupported' | 'renamed' | 'blocked'
  symbolPath: string
  tagId?: string
  rawType?: string
  oldPath?: string
  oldRawType?: string
  reason?: string
  suggestedPaths?: string[]
  changed: boolean
}

export interface SyncResult {
  rows: SyncRow[]
  catalog: TagsJson
  errors: string[]
}

/** 用整棵树核对旧地址。勾选范围只决定哪些叶子能写入候选点表。 */
export function buildTwinCatSync(catalog: TagsJson, snapshot: TwinCatSnapshot, options: SyncOptions): SyncResult {
  const { deviceId, previousDeviceId } = options
  const devices = new Map(catalog.devices.map(device => [device.id, device]))
  if (devices.size !== catalog.devices.length) return { rows: [], catalog, errors: ['点表中存在重复的数据源编号。'] }
  const target = devices.get(deviceId)
  if (!target || (target.protocol !== 'beckhoff-ads' && target.protocol !== 'simulator')) {
    return { rows: [], catalog, errors: ['请选择已有的倍福 ADS 数据源或模拟器。'] }
  }
  const ads = target.protocol === 'beckhoff-ads'
  if (!ads && snapshot.origin === 'ads-online') {
    return { rows: [], catalog, errors: ['在线核对需要选择倍福 ADS 数据源。'] }
  }
  if (previousDeviceId !== undefined && (!ads || devices.get(previousDeviceId)?.protocol !== 'simulator')) {
    return { rows: [], catalog, errors: ['只能从已有模拟器迁移到选定的倍福 ADS 数据源。'] }
  }
  return compareSymbols(catalog, snapshot, options, ads)
}

interface SymbolInfo {
  node: AdsSymbolNode
  typeKey?: string
  arrayBounds?: string
  children: number
}

interface Binding {
  tag: TagDefinition
  symbolPath: string
  rawType: string
  typeKey?: string
}

/** 后台按各维下界和上界展开直接子项，例如 [1..2,-1..1] 应有 6 个。 */
function arraySize(bounds: string): number | undefined {
  if (!bounds.startsWith('[') || !bounds.endsWith(']')) return
  let count = 1
  for (const range of bounds.slice(1, -1).split(',')) {
    const match = /^(-?\d+)\.\.(-?\d+)$/.exec(range.trim())
    if (!match || Number(match[1]) > Number(match[2])) return
    count *= Number(match[2]) - Number(match[1]) + 1
  }
  return count
}

function indexSnapshot(snapshot: TwinCatSnapshot, errors: string[]) {
  const symbols = new Map<string, SymbolInfo>()
  const version = snapshot.symbolVersion
  if (version != null && (!Number.isInteger(version) || version < 0 || version > 4294967295)) {
    errors.push('快照中的符号版本无效，请重新读取。')
  }
  // 源码和 PLCopen 可能仅包含声明的子集。在线核对还需要运行中的符号版本。
  let complete = snapshot.complete === true && !errors.length && snapshot.warnings.length === 0 &&
    (snapshot.origin === 'tmc' || snapshot.origin === 'tpy' ||
      (snapshot.origin === 'ads-online' && version != null))
  let userLeaves = 0
  for (const { node, parentPath } of snapshot.nodes) {
    const key = keyOf(node.symbolPath)
    if (!key || symbols.has(key)) {
      errors.push(`快照中变量路径为空或重复「${node.symbolPath}」。`)
      complete = false
      continue
    }
    const parent = parentPath ? symbols.get(keyOf(parentPath)) : undefined
    if (parentPath && !parent?.node.hasChildren) complete = false
    if (parent) parent.children++
    const arrayBounds = (parent?.arrayBounds ?? '') + (node.arrayBounds ?? '')
    const typeKey = node.canBind && !node.hasChildren ? adsTypeKey(node.rawType, node.stringLength) : undefined
    const entry = { node, typeKey, arrayBounds: arrayBounds || undefined, children: 0 }
    symbols.set(key, entry)
    if (node.truncated || (!node.hasChildren && isBlankTagId(node.rawType))) complete = false
    if (node.canBind) {
      const mapping = mapAdsRawTypeToHmi(node.rawType)
      if (!typeKey || !mapping.ok || mapping.dataType !== node.hmiType) {
        errors.push(`「${node.symbolPath}」的原始类型、字符串长度或画面类型不一致。`)
        complete = false
      } else if (!node.isSystem) userLeaves++
    }
  }
  for (const { node, children } of symbols.values()) {
    if (node.hasChildren !== (children > 0) || (node.childCount != null && node.childCount !== children) ||
        (node.hasChildren && node.arrayBounds && arraySize(node.arrayBounds) !== children)) {
      complete = false
    }
  }
  return { symbols, complete: complete && userLeaves > 0 }
}

function indexCatalog(catalog: TagsJson, options: SyncOptions, ads: boolean, errors: string[]) {
  const usedIds = new Set<string>()
  const byId = new Map<string, Binding>()
  const byPath = new Map<string, Binding>()
  const occupied = new Set<string>()
  const originalDevice = options.previousDeviceId ?? options.deviceId
  for (const tag of catalog.tags) {
    if (usedIds.has(tag.id)) errors.push(`点表中变量编号「${tag.id}」重复。`)
    usedIds.add(tag.id)
    if (options.previousDeviceId !== undefined && tag.deviceId === options.deviceId && tag.address?.ads) {
      occupied.add(keyOf(tag.address.ads.symbolPath))
    }
    if (tag.deviceId !== originalDevice) continue
    // 模拟器没有实际 ADS 地址，只有导入时记录的完整路径能证明来源。
    const address = ads && options.previousDeviceId === undefined ? tag.address?.ads : tag.sourceMeta
    if (!address || isBlankTagId(address.symbolPath)) continue
    const { symbolPath, rawType } = address
    const key = keyOf(symbolPath)
    const typeKey = adsTypeKey(rawType, 'stringLength' in address ? address.stringLength : undefined)
    const binding = { tag, symbolPath, rawType, typeKey }
    if (byPath.has(key)) errors.push(`数据源「${originalDevice}」中有多个变量使用路径「${symbolPath}」。`)
    byPath.set(key, binding)
    byId.set(tag.id, binding)
  }
  return { usedIds, byId, byPath, occupied }
}

function sameType(old: Binding, info: SymbolInfo) {
  return !!old.typeKey && old.typeKey === info.typeKey && old.tag.dataType === info.node.hmiType
}

function canConfirmAbsence(old: Binding, snapshot: TwinCatSnapshot, complete: boolean): boolean {
  const project = old.tag.sourceMeta?.plcProject
  return complete && !!old.typeKey && (!project || !snapshot.plcProject || project === snapshot.plcProject)
}

// 只推荐已勾选、未绑定的新路径。优先同组，限制每组数量，避免逐一比较所有新旧变量。
function suggestionsIndex() {
  const groups = new Map<string, string[]>()
  const group = (path: string) => keyOf(path.slice(0, path.lastIndexOf('.') + 1))
  function add(type: string, path: string) {
    for (const key of [type, type + ':' + group(path)]) {
      const bucket = groups.get(key) ?? []
      if (bucket.length < 5) bucket.push(path)
      groups.set(key, bucket)
    }
  }
  function find(old: Binding) {
    if (!old.typeKey) return []
    const local = groups.get(old.typeKey + ':' + group(old.symbolPath)) ?? []
    const all = groups.get(old.typeKey) ?? []
    return [...new Set([...local, ...all])].slice(0, 5)
  }
  return { add, find }
}

function sourceType(rawType: string, typeKey?: string): string {
  // 模拟器没有独立 stringLength 字段。保留 STRING 的非默认字节数以供日后转 ADS。
  return rawType.toUpperCase() === 'STRING' && typeKey && typeKey !== 'STRING(80)' ? typeKey : rawType
}

function makeMeta(snapshot: TwinCatSnapshot, info: SymbolInfo, prior?: TagSourceMeta): TagSourceMeta {
  const { node, arrayBounds, typeKey } = info
  const meta: TagSourceMeta = {
    origin: snapshot.origin, symbolPath: node.symbolPath, rawType: sourceType(node.rawType, typeKey),
  }
  // 仅同一路径可沿用先前证据。在线树可能没有工程名或注释，离线文件没有在线版本号。
  const previous = prior && keyOf(prior.symbolPath) === keyOf(node.symbolPath) &&
    (!prior.plcProject || !snapshot.plcProject || prior.plcProject === snapshot.plcProject) ? prior : undefined
  const project = snapshot.plcProject ?? previous?.plcProject
  const version = snapshot.symbolVersion ?? previous?.symbolVersion
  const comment = node.comment ?? previous?.rawComment
  const bounds = arrayBounds ?? previous?.arrayBounds
  if (project != null) meta.plcProject = project
  if (version != null) meta.symbolVersion = version
  if (comment != null) meta.rawComment = comment
  if (bounds) meta.arrayBounds = bounds
  return meta
}

function makeAddress(node: AdsSymbolNode, previous?: AdsAddress): AdsAddress {
  const ads: AdsAddress = { symbolPath: node.symbolPath, rawType: node.rawType }
  for (const field of ['stringLength', 'sourceIndexGroup', 'sourceIndexOffset'] as const) {
    const value = node[field] ?? previous?.[field]
    if (value != null) ads[field] = value
  }
  return ads
}

function describeChanges(old: Binding, next: TagSourceMeta, ads: AdsAddress | undefined, options: SyncOptions) {
  const meta = old.tag.sourceMeta
  const changes: string[] = []
  if (old.tag.deviceId !== options.deviceId) changes.push(`从模拟器转到 ${options.deviceId}`)
  if (old.symbolPath !== next.symbolPath || (meta && meta.symbolPath !== next.symbolPath)) changes.push('变量路径变化')
  if (!meta) changes.push('补充来源信息')
  if (meta?.status === 'missing') changes.push('变量已恢复')
  if (meta?.rawComment !== next.rawComment) changes.push('原始注释变化')
  if (meta?.arrayBounds !== next.arrayBounds) {
    changes.push(`数组范围 ${meta?.arrayBounds ?? '无'} → ${next.arrayBounds ?? '无'}`)
  }
  if (meta && (meta.origin !== next.origin || meta.plcProject !== next.plcProject ||
      meta.symbolVersion !== next.symbolVersion || meta.rawType !== next.rawType)) changes.push('来源信息变化')
  if (ads && !changes.length && canonicalJson(old.tag.address?.ads) !== canonicalJson(ads)) changes.push('ADS 地址信息变化')
  return changes.join('，')
}

function compareSymbols(catalog: TagsJson, snapshot: TwinCatSnapshot, options: SyncOptions, ads: boolean): SyncResult {
  const errors: string[] = []
  const rows: SyncRow[] = []
  const { deviceId, previousDeviceId, now } = options
  const { symbols, complete } = indexSnapshot(snapshot, errors)
  const { byId, byPath, usedIds, occupied } = indexCatalog(catalog, options, ads, errors)
  const selected = new Set(options.selectedPaths.map(keyOf))
  const markMissing = new Set(options.markMissingIds)
  const renamedIds = new Set<string>()
  const renames = new Map<string, Binding>()
  const suggestions = suggestionsIndex()
  const edits = new Map<string, TagDefinition>()
  const additions: TagDefinition[] = []
  const group = trimBlankText(options.defaultGroup ?? '')

  if (selected.size !== options.selectedPaths.length) errors.push('存在重复勾选的变量路径。')
  if (markMissing.size !== (options.markMissingIds?.length ?? 0)) errors.push('存在重复标记缺失的变量编号。')
  for (const { tagId, symbolPath } of options.renames ?? []) {
    const key = keyOf(symbolPath)
    const old = byId.get(tagId)
    const info = symbols.get(key)
    if (!old || !info || !selected.has(key) || !info.node.canBind || !sameType(old, info) ||
        !canConfirmAbsence(old, snapshot, complete) || symbols.has(keyOf(old.symbolPath)) ||
        byPath.has(key) || occupied.has(key) || renames.has(key) || renamedIds.has(tagId) || markMissing.has(tagId)) {
      errors.push(`无法将「${tagId}」改为「${symbolPath}」。请确认原路径已缺失，新路径已勾选、同型且未被占用。`)
      continue
    }
    renames.set(key, old)
    renamedIds.add(tagId)
  }
  for (const id of markMissing) {
    const old = byId.get(id)
    if (!old || symbols.has(keyOf(old.symbolPath)) || !canConfirmAbsence(old, snapshot, complete)) {
      errors.push(`无法确认「${id}」缺失，请取消该标记。`)
    }
  }

  for (const key of selected) {
    const info = symbols.get(key)
    if (!info || info.node.hasChildren || info.children || info.node.childCount || info.node.truncated) {
      errors.push(`勾选的路径「${key}」不是快照中的末级变量。`)
      continue
    }
    const { node, typeKey } = info
    const { symbolPath, rawType } = node
    const rename = renames.get(key)
    const old = rename ?? byPath.get(key)
    const base = old ? { symbolPath, rawType, tagId: old.tag.id, oldPath: old.symbolPath, oldRawType: old.rawType }
      : { symbolPath, rawType }
    if (!node.canBind || !typeKey || !node.hmiType) {
      rows.push({ ...base, status: 'unsupported', changed: false, reason: node.rejectReason || '此类型不能直接绑定。' })
      continue
    }
    if (previousDeviceId !== undefined && (occupied.has(key) || old?.tag.address?.modbus)) {
      const reason = occupied.has(key) ? '目标设备已使用该路径。' : '保留原有 Modbus 地址，不能同时设置 ADS 地址。'
      errors.push(`「${symbolPath}」${reason}`)
      rows.push({ ...base, status: 'blocked', changed: false, reason })
      continue
    }
    if (old && !sameType(old, info)) {
      const reason = old.typeKey === typeKey
        ? `原变量类型 ${old.tag.dataType} 与 ${rawType} 所需的 ${node.hmiType} 不符，保留原配置。`
        : `原始类型 ${old.typeKey ?? old.rawType} → ${typeKey}，保留原变量和配置。`
      rows.push({ ...base, status: 'conflict', changed: false, reason })
      continue
    }

    const previous = rename ? undefined : old?.tag
    const meta = makeMeta(snapshot, info, previous?.sourceMeta)
    const address = ads ? makeAddress(node, previousDeviceId === undefined ? previous?.address?.ads : undefined) : undefined
    const reason = old && describeChanges(old, meta, address, options)
    if (old && !reason) {
      rows.push({ ...base, status: 'unchanged', changed: false })
      continue
    }
    meta.status = 'active'
    if (now !== undefined) meta.syncedAt = now
    if (old) {
      const tag = { ...old.tag, deviceId, sourceMeta: meta }
      if (address) tag.address = { ...tag.address, ads: address }
      edits.set(tag.id, tag)
      rows.push({ ...base, status: rename ? 'renamed' : 'updated', changed: true, reason })
    } else {
      // 沿用在线 ADS 导入的编号规则。其他设备的同名变量不会被替换。
      const prefix = `${deviceId}.${symbolPath}`
      let id = usedIds.has(symbolPath) ? prefix : symbolPath
      for (let suffix = 2; usedIds.has(id); suffix++) id = `${prefix}_${suffix}`
      usedIds.add(id)
      const tag: TagDefinition = {
        id, name: trimBlankText(node.name) || trimBlankText(node.comment ?? '') || symbolPath,
        deviceId, dataType: node.hmiType, access: 'ro', sourceMeta: meta,
      }
      if (group) tag.group = group
      if (address) tag.address = { ads: address }
      additions.push(tag)
      suggestions.add(typeKey, symbolPath)
      rows.push({ ...base, tagId: id, status: 'new', changed: true })
    }
  }

  for (const [key, old] of byPath) {
    const { tag, symbolPath, rawType } = old
    if (renamedIds.has(tag.id) || selected.has(key)) continue
    const base = { tagId: tag.id, symbolPath, oldPath: symbolPath, oldRawType: rawType }
    const found = symbols.get(key)
    if (found) {
      // 旧标量变成分组或不支持的类型时，用户已无法勾选它，但路径仍然存在。
      if (!found.node.canBind) rows.push({
        ...base, status: 'unsupported', rawType: found.node.rawType, changed: false,
        reason: found.node.rejectReason || '原路径已变为分组，保留原变量。',
      })
      continue
    }
    if (!canConfirmAbsence(old, snapshot, complete)) {
      rows.push({ ...base, rawType, status: 'unknown', changed: false, reason: '快照不完整或工程不符，无法确认缺失。' })
      continue
    }
    const changed = markMissing.has(tag.id) && tag.sourceMeta?.status !== 'missing'
    if (changed) {
      const meta: TagSourceMeta = tag.sourceMeta ? { ...tag.sourceMeta } :
        { origin: snapshot.origin, symbolPath, rawType: sourceType(rawType, old.typeKey) }
      meta.status = 'missing'
      if (now !== undefined) meta.syncedAt = now
      if (snapshot.symbolVersion != null) meta.symbolVersion = snapshot.symbolVersion
      edits.set(tag.id, { ...tag, sourceMeta: meta })
    }
    rows.push({ ...base, rawType, status: 'missing', changed, suggestedPaths: suggestions.find(old) })
  }

  if (errors.length) return { rows: rows.map(row => ({ ...row, changed: false })), catalog, errors }
  if (!edits.size && !additions.length) return { rows, catalog, errors }
  const tags = catalog.tags.map(tag => edits.get(tag.id) ?? tag)
  return { rows, catalog: { ...catalog, tags: tags.concat(additions) }, errors }
}
