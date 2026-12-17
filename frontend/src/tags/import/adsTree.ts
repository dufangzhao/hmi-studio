import type {
  AdsPreviewResponse,
  AdsPreviewSelectedSymbol,
  AdsSymbolNode,
  TagDefinition,
  TagsJson,
} from '../../contracts'
import { HmiApiError } from '../../services/apiClient'

export const ADS_READ_LABEL = '从PLC读取变量（ADS）'

/** 在线变量树展平后的单行（虚拟滚动只渲染当前窗口切片）。 */
export interface AdsTreeFlatRow {
  node: AdsSymbolNode
  depth: number
  parentPath: string | null
  expanded: boolean
  loading: boolean
  error: string | null
  childrenTruncated: boolean
}

export interface AdsVirtualWindow {
  startIndex: number
  endIndex: number
  offsetTop: number
  totalHeight: number
}

/** TwinCAT 符号路径大小写不敏感；忽略首尾空白后统一转小写作为归一化键。 */
export function normalizeAdsSymbolKey(symbolPath: string): string {
  return symbolPath.trim().toLowerCase()
}

function normalizedMapLookup<T>(source: ReadonlyMap<string, T>): (path: string) => T | undefined {
  let lower: Map<string, T> | null = null
  return (path: string) => {
    if (source.has(path)) return source.get(path)
    if (source.size === 0) return undefined
    if (!lower) {
      lower = new Map()
      for (const [key, value] of source) {
        const normalized = normalizeAdsSymbolKey(key)
        if (!lower.has(normalized)) lower.set(normalized, value)
      }
    }
    return lower.get(normalizeAdsSymbolKey(path))
  }
}

function normalizedSetLookup(source: ReadonlySet<string>): (path: string) => boolean {
  let lower: Set<string> | null = null
  return (path: string) => {
    if (source.has(path)) return true
    if (source.size === 0) return false
    if (!lower) {
      lower = new Set()
      for (const key of source) lower.add(normalizeAdsSymbolKey(key))
    }
    return lower.has(normalizeAdsSymbolKey(path))
  }
}

/**
 * 按当前展开状态把在线变量树展平成可视行列表。
 *
 * - 仅展开 `expandedPaths` 中的分支；子节点来自 `childrenByPath`（按 `parentPath` 懒加载缓存）。
 * - 同一规范化 `symbolPath` 全树只输出一次，避免搜索扁平结果与展开后代重复渲染并产生重复 React key。
 * - 每一条根到叶分支独立维护 `visited` 集合（按小写归一化路径），防止异常响应造成循环引用死循环。
 * - 完整保留符号路径原样（含 `1-based` / 多维数组下标与 `{attribute 'qualified_only'}` 路径）。
 */
export function flattenAdsTree(
  roots: readonly AdsSymbolNode[],
  childrenByPath: ReadonlyMap<string, readonly AdsSymbolNode[]>,
  expandedPaths: ReadonlySet<string>,
  loadingPaths: ReadonlySet<string>,
  errorByPath: ReadonlyMap<string, string>,
  truncatedPaths: ReadonlySet<string>,
): AdsTreeFlatRow[] {
  const rows: AdsTreeFlatRow[] = []
  const emitted = new Set<string>()
  const childrenFor = normalizedMapLookup(childrenByPath)
  const errorFor = normalizedMapLookup(errorByPath)
  const isExpanded = normalizedSetLookup(expandedPaths)
  const isLoading = normalizedSetLookup(loadingPaths)
  const isTruncated = normalizedSetLookup(truncatedPaths)

  const visit = (node: AdsSymbolNode, depth: number, parentPath: string | null, ancestors: ReadonlySet<string>): void => {
    if (!node || typeof node.symbolPath !== 'string') return
    const key = normalizeAdsSymbolKey(node.symbolPath)
    if (key.length === 0 || ancestors.has(key) || emitted.has(key)) return
    emitted.add(key)

    const expanded = Boolean(node.hasChildren) && isExpanded(node.symbolPath)
    rows.push({
      node,
      depth,
      parentPath,
      expanded,
      loading: isLoading(node.symbolPath),
      error: errorFor(node.symbolPath) ?? null,
      childrenTruncated: isTruncated(node.symbolPath),
    })

    if (!expanded) return
    const children = childrenFor(node.symbolPath)
    if (!children || children.length === 0) return
    const branch = new Set(ancestors)
    branch.add(key)
    for (const child of children) visit(child, depth + 1, node.symbolPath, branch)
  }

  for (const root of roots) visit(root, 0, null, new Set())
  return rows
}

/**
 * 计算固定行高虚拟列表的渲染窗口。
 *
 * 仅渲染可见窗口加上下 `overscan` 行，5,000+ 行时 DOM 仍保持在数十行量级。
 */
export function computeVirtualWindow(
  totalCount: number,
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  overscan = 8,
): AdsVirtualWindow {
  if (!Number.isFinite(totalCount) || totalCount <= 0 || !Number.isFinite(rowHeight) || rowHeight <= 0) {
    return { startIndex: 0, endIndex: 0, offsetTop: 0, totalHeight: 0 }
  }
  const count = Math.floor(totalCount)
  const totalHeight = count * rowHeight
  const safeViewportHeight = Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0
  const maxScroll = Math.max(0, totalHeight - safeViewportHeight)
  const rawScroll = Number.isFinite(scrollTop) ? scrollTop : 0
  const clampedScroll = Math.min(Math.max(0, rawScroll), maxScroll)
  const safeOverscan = Number.isFinite(overscan) ? Math.max(0, Math.floor(overscan)) : 0

  const firstVisible = Math.floor(clampedScroll / rowHeight)
  let visibleEnd = Math.ceil((clampedScroll + safeViewportHeight) / rowHeight)
  if (visibleEnd <= firstVisible) visibleEnd = firstVisible + 1
  visibleEnd = Math.min(count, visibleEnd)

  const startIndex = Math.max(0, Math.min(count, firstVisible - safeOverscan))
  const endIndex = Math.max(startIndex, Math.min(count, visibleEnd + safeOverscan))
  return { startIndex, endIndex, offsetTop: startIndex * rowHeight, totalHeight }
}

/**
 * 严格投影为后端 `AdsPreviewSelectedSymbol` 接受的 7 个字段。
 * 绝不携带 `hmiType` / `canBind` / `hasChildren` / `arrayBounds` / `isSystem` 等展示字段，
 * 并把 `null` 转为省略，避免 `UnmappedMemberHandling.Disallow` 触发 400。
 */
export function toAdsPreviewSelectedSymbol(node: AdsSymbolNode): AdsPreviewSelectedSymbol {
  const projected: AdsPreviewSelectedSymbol = {
    symbolPath: node.symbolPath,
    rawType: node.rawType,
  }
  if (typeof node.name === 'string' && node.name.trim() !== '') projected.name = node.name
  if (typeof node.comment === 'string' && node.comment.trim() !== '') projected.comment = node.comment
  if (typeof node.stringLength === 'number' && Number.isFinite(node.stringLength)) {
    projected.stringLength = node.stringLength
  }
  if (typeof node.sourceIndexGroup === 'number' && Number.isFinite(node.sourceIndexGroup)) {
    projected.sourceIndexGroup = node.sourceIndexGroup
  }
  if (typeof node.sourceIndexOffset === 'number' && Number.isFinite(node.sourceIndexOffset)) {
    projected.sourceIndexOffset = node.sourceIndexOffset
  }
  return projected
}

type Branches = ReadonlyMap<string, readonly AdsSymbolNode[]>

export function groupSelection(
  parent: AdsSymbolNode, children: Branches, truncated: ReadonlySet<string>,
  selected: ReadonlyMap<string, AdsSymbolNode>,
) {
  let complete = true
  let count = 0
  let picked = 0
  const pending = [parent]
  const seen = new Set<string>()
  while (pending.length) {
    const node = pending.pop()!
    const key = normalizeAdsSymbolKey(node.symbolPath)
    if (seen.has(key)) continue
    seen.add(key)
    if (!node.hasChildren) {
      if (node.canBind) {
        count++
        if (selected.has(key)) picked++
      }
      continue
    }
    const branch = children.get(node.symbolPath)
    if (!branch || truncated.has(node.symbolPath) || node.truncated) complete = false
    if (branch) for (const child of branch) pending.push(child)
  }
  // 搜索后原树可能仍折叠，按路径段识别已选后代，避免 MAIN 和 MAIN2 串组。
  if (!complete && !picked) {
    for (const key of selected.keys()) {
      if (isDescendant(key, parent)) { picked++; break }
    }
  }
  const checked = complete && count > 0 && picked === count
  return { checked, mixed: !checked && picked > 0 }
}

export function isDescendant(key: string, parent: AdsSymbolNode) {
  const prefix = normalizeAdsSymbolKey(parent.symbolPath)
  return key.startsWith(prefix + '.') || key.startsWith(prefix + '[')
}

export class AdsGroupLimit extends Error {}

/** 逐层读取未展开的分组。整组读取成功后才交给界面，一次性修改选择。 */
export async function readAdsGroup(
  parent: AdsSymbolNode, children: Branches, truncated: ReadonlySet<string>,
  fetchLevel: (path: string) => Promise<{ nodes: AdsSymbolNode[]; truncated: boolean }>,
  signal: AbortSignal,
) {
  const pending = [parent]
  const seen = new Set<string>()
  const loaded = new Map(children)
  const leaves = new Map<string, AdsSymbolNode>()
  let requests = 0
  while (pending.length) {
    signal.throwIfAborted()
    const node = pending.pop()!
    const key = normalizeAdsSymbolKey(node.symbolPath)
    if (seen.has(key)) continue
    seen.add(key)
    if (!node.hasChildren) {
      if (node.canBind) leaves.set(key, node)
      continue
    }
    const path = node.symbolPath
    let branch = loaded.get(path)
    if (!branch && ++requests > 200) throw new AdsGroupLimit('分组过多。请分批勾选子分组。')
    const result = branch ? null : await fetchLevel(path)
    signal.throwIfAborted()
    if (node.truncated || truncated.has(path) || result?.truncated) {
      throw new AdsGroupLimit('只读到了部分变量，未全选。请展开数组或分批勾选。')
    }
    if (result) {
      branch = result.nodes
      loaded.set(path, branch)
    }
    if (branch) {
      if (seen.size + pending.length + branch.length > 20000) throw new AdsGroupLimit('变量过多，请分批勾选。')
      for (let i = branch.length - 1; i >= 0; i--) pending.push(branch[i])
    }
  }
  return { loaded, leaves }
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/**
 * 把 ADS 导入预览的候选测点非破坏性合并进当前点表副本。
 *
 * - 不修改输入 `catalog`，`devices` 原样深拷贝保留。
 * - 已有同 `id` 测点：`dataType` 不一致时拒绝静默强转并跳过；一致时保留全部既有手工属性，仅更新 `address.ads`。
 * - 新测点追加到 `tags` 尾部；同一批内重复 id 只追加一次。
 */
export function mergeAdsCandidatesIntoCatalog(catalog: TagsJson, preview: AdsPreviewResponse): TagsJson {
  const next = cloneJson(catalog)
  const indices = new Map(next.tags.map((tag, index) => [tag.id, index]))
  const appended = new Set<string>()
  for (const candidate of preview.candidateTags ?? []) {
    if (!candidate || typeof candidate.id !== 'string') continue
    if (appended.has(candidate.id)) continue
    const existingIndex = indices.get(candidate.id)
    if (existingIndex !== undefined) {
      const existing = next.tags[existingIndex]
      // 安全防线：类型不一致时绝不静默强转，保留原测点与全部属性。
      if (existing.deviceId !== candidate.deviceId || existing.dataType !== candidate.dataType) continue
      const merged: TagDefinition = { ...existing }
      const incomingAds = candidate.address?.ads
      if (incomingAds) {
        merged.address = { ...(existing.address ?? {}), ads: cloneJson(incomingAds) }
      }
      next.tags[existingIndex] = merged
      continue
    }
    next.tags.push(cloneJson(candidate))
    appended.add(candidate.id)
  }
  return next
}

/** 原始诊断只用于展开的技术详情。 */
export function formatAdsError(cause: unknown): string {
  if (cause instanceof HmiApiError) {
    const detail = cause.detail as { code?: unknown; message?: unknown } | undefined
    const code = typeof detail?.code === 'string' && detail.code.trim() !== '' ? detail.code : null
    const message = typeof detail?.message === 'string' && detail.message.trim() !== ''
      ? detail.message.trim()
      : null
    if (code && message) return `${code}：${message}`
    if (message) return message
    if (code) return `ADS 请求失败（${code}）。`
    return cause.message
  }
  if (cause instanceof TypeError) return '无法连接 HMI 服务，请确认上位机服务正在运行。'
  if (cause instanceof Error && cause.message) return cause.message
  return String(cause)
}
