import { equipmentSlots } from '../core/equipment'
import { screenTarget } from '../core/screenTarget'
import { isEntryCondition } from '../core/entryConditions'
import type { ScreenEdge, ScreenJson, ScreenNode, Size, TagDefinition, WidgetManifest, WidgetSlot } from '../contracts'
import { newCellId } from '../canvas/selectionEditing'
import { getWidgetManifest, resolveWidgetSlot } from '../core/widgetRegistry'
import { telemetryCardRowKey } from './telemetryCardGroups'

export interface BatchCloneOptions {
  /** 起始目标序号（整数 >= 0，如源设备为 1# 时默认 2）。 */
  startIndex: number
  /** 生成副本数量（整数 1..200）。 */
  count: number
  /** 序号步长（整数 >= 1，默认 1）。 */
  step: number
  /** 源变量前缀（如 `WT01.`），留空表示不做前缀替换。 */
  sourceTagPrefix: string
  /**
   * 目标变量前缀模板（如 `WT{n}.` 或 `WT{n:2}.`）。
   * - `{n}` 按 `tagPadWidth` 补零；
   * - `{n:k}` 按 `k` 位补零；
   * - `{raw}` 不补零。
   */
  targetTagTemplate: string
  /** `{n}` 默认数字补零位数（如 `2` 生成 `02..20`，`1` 不补零）。 */
  tagPadWidth: number
  /** 源标题/标签替换片段（如 `1# 风机` 或 `1#`），留空表示不改标题。 */
  sourceTitleToken: string
  /** 目标标题/标签模板（如 `{n}# 风机` 或 `{n}#`）。 */
  targetTitleTemplate: string
  /** 标题中 `{n}` 的默认数字补零位数（默认 `1` 不补零）。 */
  titlePadWidth: number
  /** 每行列数（原模板占第 0 格，副本从第 1 格开始按行优先排列）。 */
  columns: number
  /** 水平间距（px）。 */
  gapX: number
  /** 垂直间距（px）。 */
  gapY: number
  /** 当选中多个未编组控件时，是否把每个副本编为独立组合。 */
  groupEachCopy?: boolean
  /** 单张监测卡可要求每个读数有独立的来源。共用测量时可手动取消。 */
  independentReadings?: boolean
  /** 模板包含会打开业务弹窗的控件时，必须显式确认副本将与原设备共用同一弹窗后才允许应用。 */
  confirmSharedPopups?: boolean
}

export type BatchCloneIssueKind =
  | 'invalid_config'
  | 'missing_tag'
  | 'shared_reading'
  | 'unit_mismatch'
  | 'type_mismatch'
  | 'access_mismatch'
  | 'unrewritten_control'
  | 'duplicate_control_target'
  | 'shared_popup'
  | 'unrewritten_bindings'
  | 'unknown_slot'
  | 'out_of_bounds'

export interface BatchCloneIssue {
  severity: 'error' | 'warn'
  kind: BatchCloneIssueKind
  copyIndex?: number
  seq?: number
  sourceNodeId?: string
  nodeLabel?: string
  slotKey?: string
  sourceTagId?: string
  targetTagId?: string
  message: string
}

export interface BatchCloneCopySummary {
  copyIndex: number
  seq: number
  tagPrefix: string
  titleSample: string
  col: number
  row: number
  dx: number
  dy: number
  bounds: { x: number; y: number; width: number; height: number }
  outOfBounds: boolean
  rewrittenBindings: number
  keptReadBindings: number
  issueCount: number
  errorCount: number
}

export interface BatchClonePlan {
  canApply: boolean
  templateNodeCount: number
  templateEdgeCount: number
  externalEdgeCount: number
  templateHasControlBindings: boolean
  templateAlreadyGrouped: boolean
  /** 模板中会打开旧弹窗的去重完整弹窗 ID 列表；非空且未确认共用时阻断应用。 */
  sharedPopupTargets: string[]
  templateBounds: { x: number; y: number; width: number; height: number }
  copies: BatchCloneCopySummary[]
  addedNodes: ScreenNode[]
  addedEdges: ScreenEdge[]
  nextScreen: ScreenJson
  issues: BatchCloneIssue[]
  counts: {
    errors: number
    warnings: number
    missingTags: number
    typeMismatches: number
    accessMismatches: number
    unrewrittenControls: number
    duplicateControls: number
    sharedPopups: number
    unrewrittenBindings: number
    outOfBounds: number
  }
}

export interface BatchTemplateExtraction {
  nodes: ScreenNode[]
  internalEdges: ScreenEdge[]
  externalEdgeCount: number
  bounds: { x: number; y: number; width: number; height: number }
  groupIds: string[]
  hasControlBindings: boolean
}

export interface BatchCloneOverrides {
  allocateId?: (prefix: 'n' | 'e' | 'g') => string
  canvasSize?: Size
  resolveManifest?: (widgetId: string) => WidgetManifest | undefined
}

const TEXT_PROP_KEYS = ['title', 'label', 'text', 'subtitle'] as const
const MAX_COPY_COUNT = 200
const MAX_COLUMNS = 100
const MAX_STEP = 1000

export function formatSequenceTemplate(template: string, seq: number, defaultPadWidth: number): string {
  const pad = Number.isInteger(defaultPadWidth) && defaultPadWidth > 1 ? Math.min(defaultPadWidth, 12) : 1
  const raw = String(seq)
  const padded = pad > 1 ? raw.padStart(pad, '0') : raw
  return template
    .replace(/\{n:(\d+)\}/g, (_, widthText: string) => {
      const width = Math.min(Math.max(1, Number(widthText)), 12)
      return width > 1 ? raw.padStart(width, '0') : raw
    })
    .replace(/\{raw\}/g, raw)
    .replace(/\{n\}/g, padded)
}

function isInterlockSlotKey(slotKey: string): boolean {
  return isEntryCondition(slotKey) || slotKey.toLowerCase().includes('interlock')
}

function isWriteSlot(slot: WidgetSlot | undefined, slotKey: string): boolean {
  if (slot) return slot.direction === 'write'
  return /^(cmd|write|setpoint)/i.test(slotKey)
}

/**
 * 识别会在运行态打开业务弹窗的控件目标（`targetPopup` 优先，缺省兜底 `targetScreen`）。
 * 与 `HmiCanvas.resolveNavLink` 及各控件点击分发保持完全一致。
 */
function popupTargetOfNode(node: ScreenNode): string | null {
  const { widgetId, props } = node
  const opensPopup =
    (widgetId === 'nav-button' && props.openMode === 'popup') ||
    (widgetId === 'push-button' && props.action === 'open-popup') ||
    ((widgetId === 'vfd-converter' || widgetId === 'equipment-image' || widgetId === 'state-equipment') &&
      props.clickAction === 'open-popup')
  if (!opensPopup) return null
  const targetPopup = screenTarget(props.targetPopup)
  const targetScreen = screenTarget(props.targetScreen)
  return targetPopup || targetScreen || null
}

function collectSharedPopupTargets(nodes: readonly ScreenNode[]): string[] {
  const seen = new Set<string>()
  for (const node of nodes) {
    const target = popupTargetOfNode(node)
    if (target) seen.add(target)
  }
  return [...seen]
}

function nodeCaption(node: ScreenNode, manifest?: WidgetManifest): string {
  for (const key of TEXT_PROP_KEYS) {
    const val = node.props[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return manifest?.name ?? node.widgetId
}

export function extractBatchTemplate(
  screen: ScreenJson,
  selectedNodeIds: readonly string[],
  resolveManifest: (widgetId: string) => WidgetManifest | undefined = getWidgetManifest,
): BatchTemplateExtraction {
  const selectedSet = new Set(selectedNodeIds)
  // 保持画面原有节点顺序（含图层顺序），并过滤掉已不存在的编号。
  const nodes = screen.nodes.filter((node) => selectedSet.has(node.id))
  const idSet = new Set(nodes.map((node) => node.id))

  const internalEdges: ScreenEdge[] = []
  let externalEdgeCount = 0
  for (const edge of screen.edges) {
    const srcIn = idSet.has(edge.source.nodeId)
    const dstIn = idSet.has(edge.target.nodeId)
    if (srcIn && dstIn) internalEdges.push(edge)
    else if (srcIn || dstIn) externalEdgeCount += 1
  }

  let bounds = { x: 0, y: 0, width: 0, height: 0 }
  if (nodes.length > 0) {
    const minX = Math.min(...nodes.map((n) => n.x))
    const minY = Math.min(...nodes.map((n) => n.y))
    const maxX = Math.max(...nodes.map((n) => n.x + n.width))
    const maxY = Math.max(...nodes.map((n) => n.y + n.height))
    bounds = { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) }
  }

  const groupIds = Array.from(
    new Set(nodes.map((n) => n.groupId).filter((g): g is string => typeof g === 'string' && g.trim().length > 0)),
  )

  let hasControlBindings = false
  for (const node of nodes) {
    const manifest = resolveManifest(node.widgetId)
    for (const [slotKey, tagId] of Object.entries(node.tagBindings)) {
      if (typeof tagId !== 'string' || tagId.length === 0) continue
      const slot = manifest ? resolveWidgetSlot(manifest, slotKey) : undefined
      if (isWriteSlot(slot, slotKey) || isInterlockSlotKey(slotKey)) {
        hasControlBindings = true
        break
      }
    }
    if (hasControlBindings) break
  }

  return { nodes, internalEdges, externalEdgeCount, bounds, groupIds, hasControlBindings }
}

interface DetectedPrefix {
  sourcePrefix: string
  targetTemplate: string
  number: number
  padWidth: number
}

function parseHeadWithNumber(head: string, sep: string): DetectedPrefix | null {
  const match = head.match(/^(.*?)(\d+)([^0-9]*)$/)
  if (!match) return null
  const [, lead, digits, trail] = match
  const num = Number(digits)
  if (!Number.isSafeInteger(num)) return null
  const padWidth = digits.length > 1 && digits.startsWith('0') ? digits.length : 1
  return {
    sourcePrefix: `${head}${sep}`,
    targetTemplate: `${lead}{n}${trail}${sep}`,
    number: num,
    padWidth,
  }
}

function detectPrefixFromTagId(tagId: string): DetectedPrefix | null {
  // 严格保留原始变量编号（绝不 trim 首尾空格）。
  // 优先识别层级点号 `.`（如 `VFD_INU1.Running`、`BAY01.QF.status`、` WT01.Ia`），
  // 跳过前段不含数字的分段，避免下划线 `VFD_INU1` 被截断在 `VFD_`。
  let dotIndex = tagId.indexOf('.')
  while (dotIndex > 0) {
    const parsed = parseHeadWithNumber(tagId.slice(0, dotIndex), '.')
    if (parsed) return parsed
    dotIndex = tagId.indexOf('.', dotIndex + 1)
  }
  const sepRegex = /[._:-]/g
  let sepMatch: RegExpExecArray | null
  while ((sepMatch = sepRegex.exec(tagId)) !== null) {
    if (sepMatch.index <= 0) continue
    const parsed = parseHeadWithNumber(tagId.slice(0, sepMatch.index), sepMatch[0])
    if (parsed) return parsed
  }
  return null
}

function detectTitleRule(
  nodes: readonly ScreenNode[],
  preferredNumber: number | null,
): { sourceTitleToken: string; targetTitleTemplate: string; titlePadWidth: number; number: number | null } {
  const texts: string[] = []
  for (const node of nodes) {
    for (const key of TEXT_PROP_KEYS) {
      const value = node.props[key]
      if (typeof value === 'string' && value.trim()) texts.push(value.trim())
    }
  }
  if (texts.length === 0) {
    return { sourceTitleToken: '', targetTitleTemplate: '', titlePadWidth: 1, number: preferredNumber }
  }

  // 多节点组合：若多个文本共享形如 `1#` 的编号前缀，优先提取共享前缀，覆盖组内全部标题。
  if (texts.length > 1) {
    const numberedPrefixes = new Map<string, { count: number; token: string; template: string; pad: number; num: number }>()
    for (const text of texts) {
      const m = text.match(/^([^\d\s]*?)(\d+)([#_.:-])/)
      if (!m) continue
      const [token, lead, digits, sep] = m
      const num = Number(digits)
      if (preferredNumber !== null && num !== preferredNumber) continue
      const pad = digits.length > 1 && digits.startsWith('0') ? digits.length : 1
      const existing = numberedPrefixes.get(token)
      if (existing) existing.count += 1
      else numberedPrefixes.set(token, { count: 1, token, template: `${lead}{n}${sep}`, pad, num })
    }
    const bestShared = [...numberedPrefixes.values()].sort((a, b) => b.count - a.count)[0]
    if (bestShared && bestShared.count >= 2) {
      return {
        sourceTitleToken: bestShared.token,
        targetTitleTemplate: bestShared.template,
        titlePadWidth: bestShared.pad,
        number: bestShared.num,
      }
    }
  }

  for (const text of texts) {
    const match = text.match(/^(.*?)(\d+)(.*)$/)
    if (!match) continue
    const [, before, digits, after] = match
    const num = Number(digits)
    if (preferredNumber !== null && num !== preferredNumber) continue
    const pad = digits.length > 1 && digits.startsWith('0') ? digits.length : 1
    return {
      sourceTitleToken: text,
      targetTitleTemplate: `${before}{n}${after}`,
      titlePadWidth: pad,
      number: num,
    }
  }

  // 若首选序号未在标题中出现，退回首个包含数字的文本。
  if (preferredNumber !== null) {
    return detectTitleRule(nodes, null)
  }

  return { sourceTitleToken: '', targetTitleTemplate: '', titlePadWidth: 1, number: null }
}

/** A cabinet number may precede the device number. Only infer alternatives on a read-only card. */
function detectCardPrefix(node: ScreenNode, tags?: ReadonlyMap<string, TagDefinition>): DetectedPrefix | undefined {
  const ids = Object.values(node.tagBindings).filter(Boolean)
  const titleNumber = detectTitleRule([node], null).number
  const candidates = new Map<string, DetectedPrefix>()
  for (const id of ids) {
    for (const match of id.matchAll(/[._:-]/g)) {
      const parsed = parseHeadWithNumber(id.slice(0, match.index), match[0])
      if (parsed) candidates.set(parsed.sourcePrefix, parsed)
    }
  }
  let best: DetectedPrefix | undefined
  let bestScore = 0
  for (const option of candidates.values()) {
    const matches = ids.filter(id => id.startsWith(option.sourcePrefix))
    const sibling = formatSequenceTemplate(option.targetTemplate, option.number + 1, option.padWidth)
    const hits = tags ? matches.filter(id => tags.has(sibling + id.slice(option.sourcePrefix.length))).length : 0
    // Do not switch cabinets just because a measurement is missing from the next device.
    // Prefer a common prefix, then the caption number, then coverage of sibling tags.
    const score = (matches.length * 2 + Number(option.number === titleNumber)) * (ids.length + 1) + hits
    // With equal cabinet and device numbers, preserve the outer level. Compare the
    // position of the digit itself, not the length of any trailing text fields.
    const deeper = best && option.number === best.number && option.sourcePrefix.startsWith(best.sourcePrefix) &&
      /\d/.test(option.sourcePrefix.slice(best.sourcePrefix.length))
    if (score > bestScore || (deeper && matches.length === ids.length)) {
      bestScore = score
      best = option
    }
  }
  return best
}

/** Offer the contiguous range with at least one matching measurement per device.
 * The full plan still checks each individual row, including holes in the last device. */
export function suggestedCardCopies(
  node: ScreenNode, options: BatchCloneOptions, tags: ReadonlyMap<string, TagDefinition>,
): number {
  const { sourceTagPrefix, targetTagTemplate, tagPadWidth, startIndex, step } = options
  if (!sourceTagPrefix || !Number.isSafeInteger(startIndex) || step < 1) return 0
  const suffixes = Object.values(node.tagBindings).filter(id => id.startsWith(sourceTagPrefix))
    .map(id => id.slice(sourceTagPrefix.length))
  const seen = new Set([sourceTagPrefix])
  for (let i = 0; i < MAX_COPY_COUNT; i++) {
    const prefix = formatSequenceTemplate(targetTagTemplate, startIndex + step * i, tagPadWidth)
    if (seen.has(prefix) || !suffixes.some(suffix => tags.has(prefix + suffix))) return i
    seen.add(prefix)
  }
  return MAX_COPY_COUNT
}

export function detectBatchCloneDefaults(
  screen: ScreenJson,
  selectedNodeIds: readonly string[],
  resolveManifest: (widgetId: string) => WidgetManifest | undefined = getWidgetManifest,
  tags?: ReadonlyMap<string, TagDefinition>,
): BatchCloneOptions {
  const template = extractBatchTemplate(screen, selectedNodeIds, resolveManifest)

  const prefixCounts = new Map<string, { count: number; parsed: DetectedPrefix }>()
  for (const node of template.nodes) {
    for (const tagId of Object.values(node.tagBindings)) {
      if (typeof tagId !== 'string' || tagId.length === 0) continue
      const parsed = detectPrefixFromTagId(tagId)
      if (!parsed) continue
      const existing = prefixCounts.get(parsed.sourcePrefix)
      if (existing) existing.count += 1
      else prefixCounts.set(parsed.sourcePrefix, { count: 1, parsed })
    }
  }
  const card = template.nodes.length === 1 && template.nodes[0].widgetId === 'telemetry-card' ? template.nodes[0] : undefined
  const bestPrefix = (card && detectCardPrefix(card, tags)) ??
    [...prefixCounts.values()].sort((a, b) => b.count - a.count)[0]?.parsed ?? null
  const titleRule = detectTitleRule(template.nodes, bestPrefix?.number ?? null)
  const detectedNumber = bestPrefix?.number ?? titleRule.number

  const gridSize = screen.canvas.gridSize > 0 ? screen.canvas.gridSize : 10
  const gapX = Math.max(16, gridSize * 2)
  const gapY = Math.max(16, gridSize * 2)
  const stepWidth = Math.max(1, template.bounds.width + gapX)
  const availWidth = Math.max(stepWidth, screen.canvas.width - Math.max(0, template.bounds.x))
  const autoCols = Math.max(1, Math.min(7, Math.floor((availWidth + gapX) / stepWidth)))

  return {
    startIndex: detectedNumber !== null ? detectedNumber + 1 : 2,
    count: 3,
    step: 1,
    sourceTagPrefix: bestPrefix?.sourcePrefix ?? '',
    targetTagTemplate: bestPrefix?.targetTemplate ?? '',
    tagPadWidth: bestPrefix?.padWidth ?? 1,
    sourceTitleToken: titleRule.sourceTitleToken,
    targetTitleTemplate: titleRule.targetTitleTemplate,
    titlePadWidth: titleRule.titlePadWidth,
    columns: autoCols,
    gapX,
    gapY,
    groupEachCopy: false,
    independentReadings: !!card && Object.values(card.tagBindings).some(Boolean),
    confirmSharedPopups: false,
  }
}

interface ReplacementPair {
  from: string
  to: string
}

function extractNumberedCore(source: string, target: string): ReplacementPair | null {
  if (!source || !target || source === target) return null
  let start = 0
  const minLen = Math.min(source.length, target.length)
  while (start < minLen && source[start] === target[start]) start += 1
  let srcEnd = source.length
  let tgtEnd = target.length
  while (srcEnd > start && tgtEnd > start && source[srcEnd - 1] === target[tgtEnd - 1]) {
    srcEnd -= 1
    tgtEnd -= 1
  }
  const isTokenChar = (ch: string) => /[0-9A-Za-z_#号-]/.test(ch)
  while (start > 0 && isTokenChar(source[start - 1])) start -= 1
  while (srcEnd < source.length && isTokenChar(source[srcEnd])) srcEnd += 1
  while (tgtEnd < target.length && isTokenChar(target[tgtEnd])) tgtEnd += 1

  const coreFrom = source.slice(start, srcEnd)
  const coreTo = target.slice(start, tgtEnd)
  if (!coreFrom || !coreTo || coreFrom === coreTo) return null
  // 必须同时包含数字与非数字设备标识字符，避免抽出纯数字误伤普通参数。
  if (!/\d/.test(coreFrom) || !/[^0-9]/.test(coreFrom)) return null
  return { from: coreFrom, to: coreTo }
}

function isBoundaryUnsafe(adjacent: string | undefined, edgeChar: string, beyond: string | undefined): boolean {
  if (!adjacent) return false
  // PLC.WT01_START 和 WT01_START.ERR 都是完整编号。句末的英文句点仍是标点。
  if (/[0-9A-Za-z_]/.test(edgeChar)) {
    return /[0-9A-Za-z_]/.test(adjacent) || (adjacent === '.' && /[0-9A-Za-z_]/.test(beyond ?? ''))
  }
  if (edgeChar === '.') return /[0-9A-Za-z_]/.test(adjacent)
  return false
}

function replaceTokens(
  text: string,
  pairs: readonly ReplacementPair[],
  replaceGap: (part: string) => string = (part) => part,
): string {
  if (!text || pairs.length === 0) return replaceGap(text)
  const deduped = new Map<string, string>()
  for (const pair of pairs) {
    if (!pair.from || pair.from === pair.to) continue
    if (!deduped.has(pair.from)) deduped.set(pair.from, pair.to)
  }
  if (deduped.size === 0) return replaceGap(text)
  const ordered = [...deduped.entries()]
    .map(([from, to]) => ({ from, to }))
    .sort((a, b) => b.from.length - a.from.length)
  let out = ''
  let i = 0
  let gapStart = 0
  while (i < text.length) {
    let matched: ReplacementPair | undefined
    for (const pair of ordered) {
      if (!text.startsWith(pair.from, i)) continue
      const prev = i > 0 ? text[i - 1] : undefined
      const next = i + pair.from.length < text.length ? text[i + pair.from.length] : undefined
      if (isBoundaryUnsafe(prev, pair.from[0], text[i - 2])) continue
      if (isBoundaryUnsafe(next, pair.from[pair.from.length - 1], text[i + pair.from.length + 1])) continue
      matched = pair
      break
    }
    if (matched) {
      out += replaceGap(text.slice(gapStart, i)) + matched.to
      i += matched.from.length
      gapStart = i
    } else {
      i += 1
    }
  }
  return out + replaceGap(text.slice(gapStart))
}

function buildConfirmReplacementPairs(
  sourceTitleToken: string,
  targetTitleReplacement: string,
  sourceTagPrefix: string,
  targetPrefix: string,
  seq: number,
): ReplacementPair[] {
  const pairs: ReplacementPair[] = []
  const add = (from: string, to: string) => {
    if (from && to && from !== to) pairs.push({ from, to })
  }

  if (sourceTitleToken && targetTitleReplacement && sourceTitleToken !== targetTitleReplacement) {
    add(sourceTitleToken, targetTitleReplacement)
    const core = extractNumberedCore(sourceTitleToken, targetTitleReplacement)
    if (core) add(core.from, core.to)
  }

  if (sourceTagPrefix && targetPrefix && sourceTagPrefix !== targetPrefix) {
    add(sourceTagPrefix, targetPrefix)
    const trimSep = (value: string) => value.replace(/[._:-]+$/, '')
    const stemFrom = trimSep(sourceTagPrefix).trim()
    const stemTo = trimSep(targetPrefix).trim()
    if (stemFrom && stemTo && stemFrom !== stemTo) {
      add(stemFrom, stemTo)
      const core = extractNumberedCore(stemFrom, stemTo)
      if (core) add(core.from, core.to)
      // 拆分下划线/点号/短横线子段（如 `VFD_INU1` -> `VFD_INU2` 提取 `INU1` -> `INU2`）
      const srcParts = stemFrom.split(/[._:-]+/).filter(Boolean)
      const tgtParts = stemTo.split(/[._:-]+/).filter(Boolean)
      if (srcParts.length === tgtParts.length) {
        for (let idx = 0; idx < srcParts.length; idx += 1) {
          const sf = srcParts[idx]
          const st = tgtParts[idx]
          if (sf !== st && /\d/.test(sf) && /[^0-9]/.test(sf)) {
            add(sf, st)
          }
        }
      }
      // 兼容确认文案未补零的设备号（如前缀 `WT01.` -> `WT02.`，文案写 `WT1` -> `WT2`）
      const mFrom = stemFrom.match(/^(.*?)(\d+)([^0-9]*)$/)
      const mTo = stemTo.match(/^(.*?)(\d+)([^0-9]*)$/)
      if (mFrom && mTo) {
        const numFrom = Number(mFrom[2])
        const numTo = Number(mTo[2])
        if (Number.isSafeInteger(numFrom) && Number.isSafeInteger(numTo) && numFrom !== numTo) {
          if (mFrom[2].length > 1 && mFrom[2].startsWith('0')) {
            const unpaddedFrom = `${mFrom[1]}${numFrom}${mFrom[3]}`
            const unpaddedTo = `${mTo[1]}${numTo}${mTo[3]}`
            if (/[^0-9]/.test(unpaddedFrom)) add(unpaddedFrom, unpaddedTo)
            add(`${mFrom[2]}#`, `${mTo[2]}#`)
            add(`#${mFrom[2]}`, `#${mTo[2]}`)
            add(`${mFrom[2]}号`, `${mTo[2]}号`)
          }
          add(`${numFrom}#`, `${seq}#`)
          add(`#${numFrom}`, `#${seq}`)
          add(`${numFrom}号`, `${seq}号`)
        }
      }
    }
  }

  return pairs
}

function buildBindingReplacementPairs(
  sourceBindings: Readonly<Record<string, string>>,
  targetBindings: Readonly<Record<string, string>>,
): ReplacementPair[] {
  const pairs: ReplacementPair[] = []
  for (const [slotKey, sourceTagId] of Object.entries(sourceBindings)) {
    if (typeof sourceTagId !== 'string' || sourceTagId.length === 0) continue
    const targetTagId = targetBindings[slotKey]
    if (typeof targetTagId !== 'string' || targetTagId.length === 0) continue
    if (sourceTagId !== targetTagId) pairs.push({ from: sourceTagId, to: targetTagId })
  }
  return pairs
}

function replaceTextProps(
  props: Record<string, unknown>,
  sourceToken: string,
  replacement: string,
  sourceTagPrefix: string,
  targetPrefix: string,
  seq: number,
  sourceBindings: Readonly<Record<string, string>> = {},
  targetBindings: Readonly<Record<string, string>> = {},
): Record<string, unknown> {
  const cloned = structuredClone(props)
  const bindings = buildBindingReplacementPairs(sourceBindings, targetBindings)
  // 先定位完整变量，只有变量之间的原文才参与标题和前缀替换。新编号不再进入下一轮匹配。
  const core = extractNumberedCore(sourceToken, replacement)
  for (const key of TEXT_PROP_KEYS) {
    const value = cloned[key]
    if (typeof value !== 'string' || !value) continue
    cloned[key] = replaceTokens(value, bindings, (part) => {
      if (!sourceToken || !value.includes(sourceToken)) return part
      if (part.includes(sourceToken)) return part.replaceAll(sourceToken, replacement)
      // “1# WT01_START” 被完整变量分开后，标题的编号仍应按规则递增。
      return core ? replaceTokens(part, [core]) : part
    })
  }
  if (typeof cloned.confirmText === 'string' && cloned.confirmText.length > 0) {
    const fallback = buildConfirmReplacementPairs(sourceToken, replacement, sourceTagPrefix, targetPrefix, seq)
    cloned.confirmText = replaceTokens(cloned.confirmText, bindings, (part) => replaceTokens(part, fallback))
  }
  return cloned
}

function emptyCounts(): BatchClonePlan['counts'] {
  return {
    errors: 0,
    warnings: 0,
    missingTags: 0,
    typeMismatches: 0,
    accessMismatches: 0,
    unrewrittenControls: 0,
    duplicateControls: 0,
    sharedPopups: 0,
    unrewrittenBindings: 0,
    outOfBounds: 0,
  }
}

export function planBatchClone(
  screen: ScreenJson,
  selectedNodeIds: readonly string[],
  tagsMap: ReadonlyMap<string, TagDefinition>,
  options: BatchCloneOptions,
  overrides: BatchCloneOverrides = {},
): BatchClonePlan {
  const resolveManifest = overrides.resolveManifest ?? getWidgetManifest
  const canvasSize = overrides.canvasSize ?? screen.canvas
  const template = extractBatchTemplate(screen, selectedNodeIds, resolveManifest)
  const sharedPopupTargets = collectSharedPopupTargets(template.nodes)
  const issues: BatchCloneIssue[] = []
  const counts = emptyCounts()

  const addIssue = (issue: BatchCloneIssue) => {
    issues.push(issue)
    if (issue.severity === 'error') counts.errors += 1
    else counts.warnings += 1
    switch (issue.kind) {
      case 'missing_tag': counts.missingTags += 1; break
      case 'type_mismatch': counts.typeMismatches += 1; break
      case 'access_mismatch': counts.accessMismatches += 1; break
      case 'unrewritten_control': counts.unrewrittenControls += 1; break
      case 'duplicate_control_target': counts.duplicateControls += 1; break
      case 'shared_popup': counts.sharedPopups += 1; break
      case 'unrewritten_bindings': counts.unrewrittenBindings += 1; break
      case 'out_of_bounds': counts.outOfBounds += 1; break
    }
  }

  const invalidReturn = (): BatchClonePlan => ({
    canApply: false,
    templateNodeCount: template.nodes.length,
    templateEdgeCount: template.internalEdges.length,
    externalEdgeCount: template.externalEdgeCount,
    templateHasControlBindings: template.hasControlBindings,
    templateAlreadyGrouped: template.groupIds.length > 0,
    sharedPopupTargets,
    templateBounds: template.bounds,
    copies: [],
    addedNodes: [],
    addedEdges: [],
    nextScreen: screen,
    issues,
    counts,
  })

  if (template.nodes.length === 0) {
    addIssue({ severity: 'error', kind: 'invalid_config', message: '请先在画布中选中至少一个源设备控件作为模板。' })
    return invalidReturn()
  }
  if (!Number.isSafeInteger(options.startIndex) || options.startIndex < 0 ||
      !Number.isSafeInteger(options.startIndex + (options.count - 1) * options.step)) {
    addIssue({ severity: 'error', kind: 'invalid_config', message: '起始序号必须为不小于 0 的整数。' })
  }
  if (!Number.isInteger(options.count) || options.count < 1 || options.count > MAX_COPY_COUNT) {
    addIssue({ severity: 'error', kind: 'invalid_config', message: `副本数量必须为 1 到 ${MAX_COPY_COUNT} 之间的整数。` })
  }
  if (!Number.isInteger(options.step) || options.step < 1 || options.step > MAX_STEP) {
    addIssue({ severity: 'error', kind: 'invalid_config', message: `序号步长必须为 1 到 ${MAX_STEP} 之间的整数。` })
  }
  if (!Number.isInteger(options.columns) || options.columns < 1 || options.columns > MAX_COLUMNS) {
    addIssue({ severity: 'error', kind: 'invalid_config', message: `排列列数必须为 1 到 ${MAX_COLUMNS} 之间的整数。` })
  }
  if (!Number.isFinite(options.gapX) || !Number.isFinite(options.gapY)) {
    addIssue({ severity: 'error', kind: 'invalid_config', message: '水平与垂直间距必须为有效数字。' })
  }
  if (counts.errors > 0) return invalidReturn()

  // 收集当前画面全部已用 ID（X6 节点与边共用 ID 命名空间），确保新 ID 100% 唯一。
  const usedIds = new Set<string>([
    ...screen.nodes.map((n) => n.id),
    ...screen.edges.map((e) => e.id),
  ])
  for (const node of screen.nodes) {
    if (node.groupId) usedIds.add(node.groupId)
  }
  const rawAllocate = overrides.allocateId ?? newCellId
  const allocate = (prefix: 'n' | 'e' | 'g'): string => {
    let id = rawAllocate(prefix)
    let guard = 0
    while (usedIds.has(id) && guard < 10_000) {
      id = newCellId(prefix)
      guard += 1
    }
    usedIds.add(id)
    return id
  }

  // 计算源画面的分组人数与模板中每组被选中的人数（单成员孤立复制不新建单人组）。
  const screenGroupSizes = new Map<string, number>()
  for (const node of screen.nodes) {
    if (node.groupId) screenGroupSizes.set(node.groupId, (screenGroupSizes.get(node.groupId) ?? 0) + 1)
  }
  const templateGroupSizes = new Map<string, number>()
  for (const node of template.nodes) {
    if (node.groupId) templateGroupSizes.set(node.groupId, (templateGroupSizes.get(node.groupId) ?? 0) + 1)
  }
  const createUnifiedGroup = options.groupEachCopy === true && template.nodes.length >= 2 && templateGroupSizes.size === 0

  // 源模板涉及的所有写入与联锁点位集合：严格保留原始变量编号（绝不 trim 首尾空格）。
  const sourceControlTags = new Set<string>()
  for (const node of template.nodes) {
    const manifest = resolveManifest(node.widgetId)
    for (const [slotKey, rawTagId] of Object.entries(node.tagBindings)) {
      if (typeof rawTagId !== 'string' || rawTagId.length === 0) continue
      const slot = manifest ? resolveWidgetSlot(manifest, slotKey) : undefined
      if (isWriteSlot(slot, slotKey) || isInterlockSlotKey(slotKey)) {
        sourceControlTags.add(rawTagId)
      }
    }
  }

  // 共用旧弹窗门控：设备副本绝不能静默打开原设备控制弹窗，未显式确认共用前一律阻断应用。
  if (sharedPopupTargets.length > 0 && options.confirmSharedPopups !== true) {
    addIssue({
      severity: 'error',
      kind: 'shared_popup',
      message: `模板包含会打开旧弹窗的控件（${sharedPopupTargets.join('、')}），副本将与原设备共用同一弹窗，存在误控原设备风险；请确认允许共用弹窗后再应用，或在画面管理中复制独立弹窗。`,
    })
  }

  const seenWriteTargets = new Set<string>()
  const seenInterlockTargetsBySlot = new Map<string, Set<string>>()
  const card = template.nodes.length === 1 && template.nodes[0].widgetId === 'telemetry-card' ? template.nodes[0] : undefined
  const independent = card && options.independentReadings
  const usedReadings = new Set<string>()
  const rowUnits = new Map<string, string>()
  if (card && (independent || Object.keys(card.tagBindings).length > 0)) {
    const rows = Array.isArray(card.props.rows) ? card.props.rows : []
    rows.forEach((row, index) => {
      const key = telemetryCardRowKey(row ?? {}, index)
      if (!card.tagBindings[key] || rowUnits.has(key))
        addIssue({ severity: 'error', kind: 'invalid_config', message: `原卡片第 ${index + 1} 行未绑定或行编号重复。` })
      rowUnits.set(key, typeof row?.unit === 'string' ? row.unit.trim() : '')
    })
    for (const [key, id] of Object.entries(card.tagBindings)) {
      const tag = tagsMap.get(id)
      if (!tag || tag.access === 'wo' || (independent && usedReadings.has(id))) {
        addIssue({ severity: 'error', kind: 'invalid_config', message: `原卡片变量「${id}」缺失、不可读或重复。` })
      }
      const unit = rowUnits.get(key)
      if (unit && tag?.unit?.trim() && unit !== tag.unit.trim()) {
        addIssue({ severity: 'error', kind: 'unit_mismatch', message: `原卡片「${id}」显示 ${unit}，点表单位为 ${tag.unit}。` })
      }
      usedReadings.add(id)
    }
    for (const existing of screen.nodes) {
      if (existing.widgetId === 'telemetry-card' && existing.id !== card.id) {
        for (const id of Object.values(existing.tagBindings)) usedReadings.add(id)
      }
    }
  }

  const addedNodes: ScreenNode[] = []
  const addedEdges: ScreenEdge[] = []
  const copies: BatchCloneCopySummary[] = []

  const sourceTagPrefix = options.sourceTagPrefix
  const sourceTitleToken = options.sourceTitleToken
  const pitchX = template.bounds.width + options.gapX
  const pitchY = template.bounds.height + options.gapY

  for (let copyIndex = 0; copyIndex < options.count; copyIndex += 1) {
    const seq = options.startIndex + copyIndex * options.step
    // 第 0 格由源模板占据，副本从 slot = copyIndex + 1 开始按列自动排布。
    const slotPos = copyIndex + 1
    const col = slotPos % options.columns
    const row = Math.floor(slotPos / options.columns)
    const dx = col * pitchX
    const dy = row * pitchY

    const targetPrefix = sourceTagPrefix
      ? formatSequenceTemplate(options.targetTagTemplate, seq, options.tagPadWidth)
      : ''
    const targetTitleReplacement = sourceTitleToken
      ? formatSequenceTemplate(options.targetTitleTemplate, seq, options.titlePadWidth)
      : ''

    const nodeIdMap = new Map<string, string>()
    const groupIdMap = new Map<string, string>()
    for (const [groupId, copiedCount] of templateGroupSizes.entries()) {
      const existingCount = screenGroupSizes.get(groupId) ?? copiedCount
      if (copiedCount > 1 || existingCount <= 1) {
        groupIdMap.set(groupId, allocate('g'))
      }
    }
    const unifiedGroupId = createUnifiedGroup ? allocate('g') : undefined

    let rewrittenBindings = 0
    let keptReadBindings = 0
    let copyErrorCount = 0
    let copyIssueCount = 0
    const copyWriteTagsThisIteration = new Set<string>()
    const copyNodes: ScreenNode[] = []

    const pushCopyIssue = (issue: Omit<BatchCloneIssue, 'copyIndex' | 'seq'>) => {
      copyIssueCount += 1
      if (issue.severity === 'error') copyErrorCount += 1
      addIssue({ ...issue, copyIndex, seq })
    }

    for (const sourceNode of template.nodes) {
      const manifest = resolveManifest(sourceNode.widgetId)
      const caption = nodeCaption(sourceNode, manifest)
      const newNodeId = allocate('n')
      nodeIdMap.set(sourceNode.id, newNodeId)

      const nextBindings: Record<string, string> = {}
      for (const [slotKey, rawTagId] of Object.entries(sourceNode.tagBindings)) {
        if (typeof rawTagId !== 'string' || rawTagId.length === 0) continue
        // 严格保留原始变量编号，不得 trim 掉合法首尾空格。
        const sourceTagId = rawTagId
        const slot = manifest ? resolveWidgetSlot(manifest, slotKey) : undefined
        const writeSlot = isWriteSlot(slot, slotKey)
        const interlockSlot = isInterlockSlotKey(slotKey)
        const sensitiveControl = writeSlot || interlockSlot

        const matchesPrefix = sourceTagPrefix.length > 0 && sourceTagId.startsWith(sourceTagPrefix)
        const targetTagId = matchesPrefix
          ? `${targetPrefix}${sourceTagId.slice(sourceTagPrefix.length)}`
          : sourceTagId
        const rewritten = targetTagId !== sourceTagId
        if (rewritten) rewrittenBindings += 1
        else if (!sensitiveControl) keptReadBindings += 1

        nextBindings[slotKey] = targetTagId

        if (manifest && !slot) {
          pushCopyIssue({
            severity: 'error',
            kind: 'unknown_slot',
            sourceNodeId: sourceNode.id,
            nodeLabel: caption,
            slotKey,
            sourceTagId,
            targetTagId,
            message: `序号 ${seq} · 「${caption}」槽位「${slotKey}」不在控件清单定义中。`,
          })
          continue
        }

        // 严格安全护栏：写入目标和联锁绑定绝不能未经改写直接沿用原设备点位，也不能多副本撞向同一写目标。
        if (sensitiveControl) {
          if (!rewritten || sourceControlTags.has(targetTagId)) {
            pushCopyIssue({
              severity: 'error',
              kind: 'unrewritten_control',
              sourceNodeId: sourceNode.id,
              nodeLabel: caption,
              slotKey,
              sourceTagId,
              targetTagId,
              message: writeSlot
                ? `序号 ${seq} · 写入槽位「${slot?.label ?? slotKey}」目标「${sourceTagId}」未被前缀规则改写，拒绝复制原设备控制指令。`
                : `序号 ${seq} · 联锁槽位「${slot?.label ?? slotKey}」绑定「${sourceTagId}」未被前缀规则改写，拒绝将原设备联锁沿用到副本。`,
            })
            continue
          }

          if (writeSlot) {
            if (seenWriteTargets.has(targetTagId)) {
              pushCopyIssue({
                severity: 'error',
                kind: 'duplicate_control_target',
                sourceNodeId: sourceNode.id,
                nodeLabel: caption,
                slotKey,
                sourceTagId,
                targetTagId,
                message: `序号 ${seq} · 多个副本映射到同一写入目标「${targetTagId}」，请检查编号规则中的 {n} 占位符。`,
              })
              continue
            }
            copyWriteTagsThisIteration.add(targetTagId)
          } else if (interlockSlot) {
            const slotScopeKey = `${sourceNode.id}:${slotKey}`
            const seenForSlot = seenInterlockTargetsBySlot.get(slotScopeKey) ?? new Set<string>()
            if (seenForSlot.has(targetTagId)) {
              pushCopyIssue({
                severity: 'error',
                kind: 'duplicate_control_target',
                sourceNodeId: sourceNode.id,
                nodeLabel: caption,
                slotKey,
                sourceTagId,
                targetTagId,
                message: `序号 ${seq} · 多个副本映射到同一联锁点位「${targetTagId}」，请检查编号规则中的 {n} 占位符。`,
              })
              continue
            }
            seenForSlot.add(targetTagId)
            seenInterlockTargetsBySlot.set(slotScopeKey, seenForSlot)
          }
        }

        // 点表存在性校验：缺失不可应用。
        const targetTag = tagsMap.get(targetTagId)
        if (!targetTag) {
          pushCopyIssue({
            severity: 'error',
            kind: 'missing_tag',
            sourceNodeId: sourceNode.id,
            nodeLabel: caption,
            slotKey,
            sourceTagId,
            targetTagId,
            message: `序号 ${seq} · 点表缺失变量「${targetTagId}」（槽位：${slot?.label ?? slotKey}）。`,
          })
          continue
        }

        // 数据类型校验（含联锁必须为 bool）。
        if (card) {
          const source = tagsMap.get(sourceTagId)
          const details = { sourceNodeId: sourceNode.id, nodeLabel: caption, slotKey, sourceTagId, targetTagId }
          if (usedReadings.has(targetTagId)) {
            pushCopyIssue({ ...details, severity: independent ? 'error' : 'warn', kind: 'shared_reading',
              message: `第 ${seq} 台重复使用「${targetTagId}」，请核对变量前缀。` })
          }
          usedReadings.add(targetTagId)
          if (source && source.dataType !== targetTag.dataType &&
              [source.dataType, targetTag.dataType].some(type => type === 'bool' || type === 'string')) {
            pushCopyIssue({ ...details, severity: 'error', kind: 'type_mismatch',
              message: `第 ${seq} 台「${targetTagId}」的类型与「${sourceTagId}」不一致。` })
          }
          const expected = source?.unit?.trim() || rowUnits.get(slotKey) || ''
          const actual = targetTag.unit?.trim() || ''
          if (expected !== actual && (source?.unit?.trim() || actual)) {
            pushCopyIssue({ ...details, severity: 'error', kind: 'unit_mismatch',
              message: `第 ${seq} 台「${targetTagId}」单位为 ${actual || '空'}，原卡片为 ${expected || '空'}。` })
          }
        }
        if (slot && !slot.dataTypes.includes(targetTag.dataType)) {
          pushCopyIssue({
            severity: 'error',
            kind: 'type_mismatch',
            sourceNodeId: sourceNode.id,
            nodeLabel: caption,
            slotKey,
            sourceTagId,
            targetTagId,
            message: `序号 ${seq} · 变量「${targetTagId}」类型（${targetTag.dataType}）与槽位「${slot.label}」要求（${slot.dataTypes.join('/')}）不符。`,
          })
        } else if (interlockSlot && targetTag.dataType !== 'bool') {
          pushCopyIssue({
            severity: 'error',
            kind: 'type_mismatch',
            sourceNodeId: sourceNode.id,
            nodeLabel: caption,
            slotKey,
            sourceTagId,
            targetTagId,
            message: `序号 ${seq} · 联锁变量「${targetTagId}」必须为 bool 类型（当前为 ${targetTag.dataType}）。`,
          })
        }

        // 读写权限校验（对齐后端 HMI008 与 allowWrite 保护）。
        if (writeSlot) {
          if (targetTag.access === 'ro') {
            pushCopyIssue({
              severity: 'error',
              kind: 'access_mismatch',
              sourceNodeId: sourceNode.id,
              nodeLabel: caption,
              slotKey,
              sourceTagId,
              targetTagId,
              message: `序号 ${seq} · 写入槽位「${slot?.label ?? slotKey}」不能绑定只读（ro）变量「${targetTagId}」。`,
            })
          } else if (targetTag.allowWrite === false) {
            pushCopyIssue({
              severity: 'error',
              kind: 'access_mismatch',
              sourceNodeId: sourceNode.id,
              nodeLabel: caption,
              slotKey,
              sourceTagId,
              targetTagId,
              message: `序号 ${seq} · 变量「${targetTagId}」已禁用写入（allowWrite=false），不能绑定到控制槽位。`,
            })
          }
        } else if (isEntryCondition(slotKey) && targetTag.access !== 'ro') {
          pushCopyIssue({ severity: 'error', kind: 'access_mismatch', sourceNodeId: sourceNode.id,
            nodeLabel: caption, slotKey, sourceTagId, targetTagId,
            message: `序号 ${seq} · 本控件操作条件「${targetTagId}」必须是只读变量。` })
        } else if (targetTag.access === 'wo') {
          pushCopyIssue({
            severity: 'error',
            kind: 'access_mismatch',
            sourceNodeId: sourceNode.id,
            nodeLabel: caption,
            slotKey,
            sourceTagId,
            targetTagId,
            message: `序号 ${seq} · 读取槽位「${slot?.label ?? slotKey}」不能绑定只写（wo）变量「${targetTagId}」。`,
          })
        }
      }

      const nextProps = replaceTextProps(
        sourceNode.props,
        sourceTitleToken,
        targetTitleReplacement,
        sourceTagPrefix,
        targetPrefix,
        seq,
        sourceNode.tagBindings,
        nextBindings,
      )
      if (card && Array.isArray(nextProps.rows)) {
        // Follow labels copied from the catalog. Preserve operator-defined captions.
        nextProps.rows.forEach((item, index) => {
          if (!item || typeof item !== 'object') return
          const key = telemetryCardRowKey(item, index)
          const original = tagsMap.get(sourceNode.tagBindings[key])
          const target = tagsMap.get(nextBindings[key])
          if (original && target?.name && item.label === original.name) item.label = target.name
        })
      }
      const { groupId: sourceGroupId, locked: sourceLocked, ...rest } = sourceNode
      const nextGroupId = unifiedGroupId ?? (sourceGroupId ? groupIdMap.get(sourceGroupId) : undefined)
      const clonedNode: ScreenNode = {
        ...structuredClone(rest),
        id: newNodeId,
        x: sourceNode.x + dx,
        y: sourceNode.y + dy,
        props: nextProps,
        tagBindings: nextBindings,
        ...(sourceLocked === false ? { locked: false } : {}),
        ...(nextGroupId ? { groupId: nextGroupId } : {}),
      }
      if (sourceNode.equipmentId && equipmentSlots(sourceNode.widgetId).some(k =>
        sourceNode.tagBindings[k] !== nextBindings[k])) delete clonedNode.equipmentId
      copyNodes.push(clonedNode)
      addedNodes.push(clonedNode)
    }

    for (const writeTag of copyWriteTagsThisIteration) seenWriteTargets.add(writeTag)

    const copyEdges: ScreenEdge[] = []
    for (const sourceEdge of template.internalEdges) {
      const nextSourceId = nodeIdMap.get(sourceEdge.source.nodeId)
      const nextTargetId = nodeIdMap.get(sourceEdge.target.nodeId)
      if (!nextSourceId || !nextTargetId) continue
      const nextLabel =
        sourceTitleToken && typeof sourceEdge.label === 'string' && sourceEdge.label.includes(sourceTitleToken)
          ? sourceEdge.label.replaceAll(sourceTitleToken, targetTitleReplacement)
          : sourceEdge.label
      const clonedEdge: ScreenEdge = {
        ...structuredClone(sourceEdge),
        id: allocate('e'),
        source: { ...sourceEdge.source, nodeId: nextSourceId },
        target: { ...sourceEdge.target, nodeId: nextTargetId },
        ...(sourceEdge.vertices
          ? { vertices: sourceEdge.vertices.map(({ x, y }) => ({ x: x + dx, y: y + dy })) }
          : {}),
        ...(nextLabel !== undefined ? { label: nextLabel } : {}),
      }
      copyEdges.push(clonedEdge)
      addedEdges.push(clonedEdge)
    }

    const copyBounds = {
      x: template.bounds.x + dx,
      y: template.bounds.y + dy,
      width: template.bounds.width,
      height: template.bounds.height,
    }
    const edgePointOut = copyEdges.some((edge) =>
      (edge.vertices ?? []).some((v) => v.x < 0 || v.y < 0 || v.x > canvasSize.width || v.y > canvasSize.height),
    )
    const nodeOut = copyNodes.some(
      (n) => n.x < 0 || n.y < 0 || n.x + n.width > canvasSize.width || n.y + n.height > canvasSize.height,
    )
    const outOfBounds = nodeOut || edgePointOut
    if (outOfBounds) {
      const right = Math.round(copyBounds.x + copyBounds.width)
      const bottom = Math.round(copyBounds.y + copyBounds.height)
      pushCopyIssue({
        severity: 'warn',
        kind: 'out_of_bounds',
        message: `序号 ${seq} 副本超出画布边界（位置 ${Math.round(copyBounds.x)},${Math.round(copyBounds.y)} → ${right},${bottom}；画布 ${canvasSize.width}×${canvasSize.height}）。`,
      })
    }

    const titleSample = copyNodes.length > 0 ? nodeCaption(copyNodes[0], resolveManifest(copyNodes[0].widgetId)) : `#${seq}`
    copies.push({
      copyIndex,
      seq,
      tagPrefix: targetPrefix,
      titleSample,
      col,
      row,
      dx,
      dy,
      bounds: copyBounds,
      outOfBounds,
      rewrittenBindings,
      keptReadBindings,
      issueCount: copyIssueCount,
      errorCount: copyErrorCount,
    })
  }

  // 若模板存在变量绑定但没有任何一条被改写，禁止呈现为“校验全部通过”的全新独立设备。
  const totalRewrittenBindings = copies.reduce((sum, copy) => sum + copy.rewrittenBindings, 0)
  const keptReadPerCopy = copies[0]?.keptReadBindings ?? 0
  if (!card && totalRewrittenBindings === 0 && keptReadPerCopy > 0) {
    addIssue({
      severity: 'warn',
      kind: 'unrewritten_bindings',
      message: `未改写任何变量绑定（每组副本仍沿用原设备 ${keptReadPerCopy} 个只读测点，并非独立设备）；请确认源变量前缀是否匹配实际测点编号。`,
    })
  }

  const nextScreen: ScreenJson = {
    ...screen,
    nodes: [...screen.nodes, ...addedNodes],
    edges: [...screen.edges, ...addedEdges],
  }

  return {
    canApply: counts.errors === 0 && addedNodes.length > 0,
    templateNodeCount: template.nodes.length,
    templateEdgeCount: template.internalEdges.length,
    externalEdgeCount: template.externalEdgeCount,
    templateHasControlBindings: template.hasControlBindings,
    templateAlreadyGrouped: template.groupIds.length > 0,
    sharedPopupTargets,
    templateBounds: template.bounds,
    copies,
    addedNodes,
    addedEdges,
    nextScreen,
    issues,
    counts,
  }
}
