import type { AdsSymbolNode, TagDefinition, TagSourceMeta, TwinCatSnapshot } from '../../contracts'
import { formatAdsTypeDisplay } from '../tagType'
import { adsTypeKey } from '../tagValidation'
import { normalizeAdsSymbolKey } from './adsTree'

export const TWINCAT_MAX_FILES = 256
export const TWINCAT_MAX_BYTES = 16 * 1024 * 1024
export const TWINCAT_FILE_ACCEPT = '.tmc,.tpy,.xml,.plcproj,.TcGVL,.TcPOU,.TcDUT'

const SOURCE_FILE_RE = /\.(plcproj|tcgvl|tcpou|tcdut)$/i
const SINGLE_FILE_RE = /\.(tmc|tpy|xml)$/i
const PLCPROJ_RE = /\.plcproj$/i

export interface FolderProjectScope {
  id: string
  label: string
  plcprojPath: string
  dirPrefix: string
  files: File[]
}

export type PreparedUpload =
  | {
      kind: 'ready'
      files: File[]
      label: string
      skippedCount: number
    }
  | {
      kind: 'choose-project'
      folderLabel: string
      projects: FolderProjectScope[]
      skippedCount: number
    }
  | {
      kind: 'error'
      message: string
    }

function logicalPathOf(file: File): string {
  return (file.webkitRelativePath || file.name).replaceAll('\\', '/')
}

function dirPrefixOf(path: string): string {
  const index = path.lastIndexOf('/')
  return index >= 0 ? path.slice(0, index + 1) : ''
}

function checkBatchLimits(files: readonly File[]): string | null {
  if (files.length === 0) return '请选择一个编译文件、PLCopen XML 或包含源码的文件夹。'
  if (files.length > TWINCAT_MAX_FILES) {
    return `每次最多上传 ${TWINCAT_MAX_FILES} 个文件（当前 ${files.length} 个），请缩小目录范围。`
  }
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0)
  if (totalBytes > TWINCAT_MAX_BYTES) {
    return '所选文件合计超过 16 MiB 上限，请缩小目录范围或单独选择编译文件。'
  }
  return null
}

/** 整理单文件/多选源码上传，拒绝混合编译文件与源码。 */
export function prepareFileSelection(files: readonly File[]): PreparedUpload {
  if (files.length === 0) {
    return { kind: 'error', message: '请选择 .tmc、.tpy、PLCopen XML 或 TwinCAT 源码文件。' }
  }
  const single = files.filter(file => SINGLE_FILE_RE.test(file.name))
  const source = files.filter(file => SOURCE_FILE_RE.test(file.name))
  const ignored = files.length - single.length - source.length

  if (single.length > 0) {
    if (single.length > 1 || source.length > 0) {
      return { kind: 'error', message: 'TMC、TPY 或 PLCopen XML 需单独上传，不能与源码或其他文件混选。' }
    }
    const limitError = checkBatchLimits(single)
    if (limitError) return { kind: 'error', message: limitError }
    return { kind: 'ready', files: single, label: single[0].name, skippedCount: ignored }
  }

  if (source.length === 0) {
    return { kind: 'error', message: '仅支持 .tmc、.tpy、.xml、.plcproj、.TcGVL、.TcPOU、.TcDUT 文件。' }
  }
  const projects = source.filter(file => PLCPROJ_RE.test(file.name))
  if (projects.length > 1) {
    return { kind: 'error', message: '检测到多个 .plcproj 工程文件，请只选择一个工程的源码。' }
  }
  if (source.length === projects.length) {
    return { kind: 'error', message: '除 .plcproj 外，还需包含至少一个 .TcGVL、.TcPOU 或 .TcDUT 源码文件。' }
  }
  const limitError = checkBatchLimits(source)
  if (limitError) return { kind: 'error', message: limitError }
  const label = projects[0]?.name ?? `${source[0].name}${source.length > 1 ? ` 等 ${source.length} 个源码文件` : ''}`
  return { kind: 'ready', files: source, label, skippedCount: ignored }
}

/**
 * 整理文件夹选择结果：仅保留允许的源码文件（含 .plcproj）和逻辑相对路径，
 * 严禁把 .tmc/.tpy/无关文件传给服务端；包含多个 .plcproj 时要求用户先明确选定单个工程。
 */
export function prepareFolderSelection(files: readonly File[]): PreparedUpload {
  if (files.length === 0) {
    return { kind: 'error', message: '所选文件夹为空。' }
  }
  const firstPath = logicalPathOf(files[0])
  const folderLabel = firstPath.includes('/') ? firstPath.split('/')[0] : '已选文件夹'
  const allowed = files.filter(file => SOURCE_FILE_RE.test(file.name))
  const skippedCount = files.length - allowed.length

  if (allowed.length === 0) {
    return {
      kind: 'error',
      message: '文件夹内未找到 .TcGVL、.TcPOU、.TcDUT 或 .plcproj 源码文件（文件夹模式不会上传 .tmc 或无关文件）。',
    }
  }

  const plcprojs = allowed.filter(file => PLCPROJ_RE.test(file.name))
  if (plcprojs.length > 1) {
    const projects: FolderProjectScope[] = plcprojs.map((proj) => {
      const plcprojPath = logicalPathOf(proj)
      const dirPrefix = dirPrefixOf(plcprojPath)
      const scoped = allowed.filter((item) => {
        const itemPath = logicalPathOf(item)
        if (dirPrefix && !itemPath.toLowerCase().startsWith(dirPrefix.toLowerCase())) return false
        if (PLCPROJ_RE.test(item.name) && item !== proj) return false
        return true
      })
      return {
        id: plcprojPath,
        label: plcprojPath,
        plcprojPath,
        dirPrefix,
        files: scoped,
      }
    })
    return { kind: 'choose-project', folderLabel, projects, skippedCount }
  }

  if (allowed.length === plcprojs.length) {
    return { kind: 'error', message: '文件夹内只有 .plcproj，缺少 .TcGVL、.TcPOU 或 .TcDUT 源码文件。' }
  }
  const limitError = checkBatchLimits(allowed)
  if (limitError) return { kind: 'error', message: limitError }
  return {
    kind: 'ready',
    files: allowed,
    label: `${folderLabel}（${allowed.length} 个源码文件）`,
    skippedCount,
  }
}

export function validateScopedProject(scope: FolderProjectScope): PreparedUpload {
  const sourceOnly = scope.files.filter(file => !PLCPROJ_RE.test(file.name))
  if (sourceOnly.length === 0) {
    return { kind: 'error', message: `工程「${scope.label}」下未找到可解析的源码文件。` }
  }
  const limitError = checkBatchLimits(scope.files)
  if (limitError) return { kind: 'error', message: limitError }
  return {
    kind: 'ready',
    files: scope.files,
    label: `${scope.label}（${scope.files.length} 个源码文件）`,
    skippedCount: 0,
  }
}

export interface SnapshotTreeEntry {
  key: string
  node: AdsSymbolNode
  parentKey: string | null
  children: string[]
  typeKey?: string
}

export interface SnapshotTreeIndex {
  entries: Map<string, SnapshotTreeEntry>
  roots: string[]
  userLeafCount: number
  systemLeafCount: number
  bindableLeafCount: number
  hasGroupNodes: boolean
}

export interface SnapshotFlatRow {
  key: string
  node: AdsSymbolNode
  depth: number
  hasVisibleChildren: boolean
  expanded: boolean
  directMatch: boolean
}

export function buildSnapshotTreeIndex(snapshot: TwinCatSnapshot): SnapshotTreeIndex {
  const entries = new Map<string, SnapshotTreeEntry>()
  const roots: string[] = []
  let userLeafCount = 0
  let systemLeafCount = 0
  let bindableLeafCount = 0
  let hasGroupNodes = false

  for (const item of snapshot.nodes) {
    const node = item.node
    const key = normalizeAdsSymbolKey(node.symbolPath)
    if (!key || entries.has(key)) continue
    const rawParent = item.parentPath ? normalizeAdsSymbolKey(item.parentPath) : null
    const parentKey = rawParent && entries.has(rawParent) ? rawParent : null
    const typeKey = node.canBind && !node.hasChildren ? adsTypeKey(node.rawType, node.stringLength) : undefined
    const entry: SnapshotTreeEntry = { key, node, parentKey, children: [], typeKey }
    entries.set(key, entry)
    if (parentKey) {
      entries.get(parentKey)!.children.push(key)
    } else {
      roots.push(key)
    }
    if (node.hasChildren) {
      hasGroupNodes = true
    } else {
      if (node.isSystem) systemLeafCount += 1
      else userLeafCount += 1
      if (node.canBind) bindableLeafCount += 1
    }
  }

  return { entries, roots, userLeafCount, systemLeafCount, bindableLeafCount, hasGroupNodes }
}

export function matchesSnapshotQuery(node: AdsSymbolNode, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  if (node.symbolPath.toLowerCase().includes(needle)) return true
  if (node.name.toLowerCase().includes(needle)) return true
  if (node.rawType.toLowerCase().includes(needle)) return true
  if (node.hmiType && formatAdsTypeDisplay(node.hmiType, node.rawType).toLowerCase().includes(needle)) return true
  if (node.comment && node.comment.toLowerCase().includes(needle)) return true
  return false
}

function subtreeVisibleCheck(
  index: SnapshotTreeIndex,
  hideSystem: boolean,
  query: string,
): { visible: Set<string>; directMatches: Set<string> } {
  const visible = new Set<string>()
  const directMatches = new Set<string>()
  const searching = query.trim().length > 0

  const visit = (key: string, ancestors: Set<string>): boolean => {
    if (ancestors.has(key)) return false
    const entry = index.entries.get(key)
    if (!entry) return false
    if (hideSystem && entry.node.isSystem) return false

    const matched = searching ? matchesSnapshotQuery(entry.node, query) : true
    if (searching && matched) directMatches.add(key)

    let childVisible = false
    if (entry.children.length > 0) {
      ancestors.add(key)
      for (const childKey of entry.children) {
        if (visit(childKey, ancestors)) childVisible = true
      }
      ancestors.delete(key)
    }

    if (entry.node.hasChildren && hideSystem && entry.children.length > 0 && !childVisible) {
      return false
    }
    const keep = searching ? (matched || childVisible) : true
    if (keep) visible.add(key)
    return keep
  }

  for (const rootKey of index.roots) visit(rootKey, new Set())
  return { visible, directMatches }
}

export function flattenSnapshotTree(
  index: SnapshotTreeIndex,
  expandedKeys: ReadonlySet<string>,
  hideSystem: boolean,
  searchQuery: string,
): SnapshotFlatRow[] {
  const searching = searchQuery.trim().length > 0
  const { visible, directMatches } = subtreeVisibleCheck(index, hideSystem, searchQuery)
  const rows: SnapshotFlatRow[] = []

  const emit = (key: string, depth: number, ancestors: Set<string>) => {
    if (!visible.has(key) || ancestors.has(key)) return
    const entry = index.entries.get(key)
    if (!entry) return
    const visibleChildren = entry.children.filter(childKey => visible.has(childKey))
    const hasVisibleChildren = visibleChildren.length > 0
    const expanded = hasVisibleChildren && (searching || expandedKeys.has(key))
    rows.push({
      key,
      node: entry.node,
      depth,
      hasVisibleChildren,
      expanded,
      directMatch: searching ? directMatches.has(key) : true,
    })
    if (!expanded) return
    ancestors.add(key)
    for (const childKey of visibleChildren) emit(childKey, depth + 1, ancestors)
    ancestors.delete(key)
  }

  for (const rootKey of index.roots) emit(rootKey, 0, new Set())
  return rows
}

export function collectDescendantBindableLeaves(
  index: SnapshotTreeIndex,
  groupKey: string,
  hideSystem: boolean,
): string[] {
  const result: string[] = []
  const stack = [groupKey]
  const seen = new Set<string>()
  while (stack.length > 0) {
    const key = stack.pop()!
    if (seen.has(key)) continue
    seen.add(key)
    const entry = index.entries.get(key)
    if (!entry) continue
    if (hideSystem && entry.node.isSystem) continue
    if (!entry.node.hasChildren) {
      if (entry.node.canBind) result.push(entry.key)
      continue
    }
    for (let i = entry.children.length - 1; i >= 0; i--) {
      stack.push(entry.children[i])
    }
  }
  return result
}

export function snapshotGroupSelection(
  index: SnapshotTreeIndex,
  groupKey: string,
  selectedKeys: ReadonlySet<string>,
  hideSystem: boolean,
): { checked: boolean; mixed: boolean; selectableCount: number } {
  const leaves = collectDescendantBindableLeaves(index, groupKey, hideSystem)
  if (leaves.length === 0) return { checked: false, mixed: false, selectableCount: 0 }
  let picked = 0
  for (const key of leaves) {
    if (selectedKeys.has(key)) picked += 1
  }
  const checked = picked === leaves.length
  return { checked, mixed: !checked && picked > 0, selectableCount: leaves.length }
}

export function allGroupKeys(index: SnapshotTreeIndex, hideSystem: boolean): Set<string> {
  const keys = new Set<string>()
  for (const entry of index.entries.values()) {
    if (hideSystem && entry.node.isSystem) continue
    if (entry.children.length > 0) keys.add(entry.key)
  }
  return keys
}

export function existingBoundKeysForDevice(
  tags: readonly TagDefinition[],
  deviceId: string,
  isAds: boolean,
  previousDeviceId?: string,
): Set<string> {
  const ownerId = previousDeviceId ?? deviceId
  const keys = new Set<string>()
  for (const tag of tags) {
    if (tag.deviceId !== ownerId) continue
    const address = isAds && previousDeviceId === undefined ? tag.address?.ads : tag.sourceMeta
    if (address?.symbolPath && address.symbolPath.trim()) {
      keys.add(normalizeAdsSymbolKey(address.symbolPath))
    }
  }
  return keys
}

export function compatibleRenameCandidates(
  index: SnapshotTreeIndex,
  tag: TagDefinition,
  isAds: boolean,
  previousDeviceId: string | undefined,
  existingOriginKeys: ReadonlySet<string>,
  occupiedTargetKeys: ReadonlySet<string>,
  usedRenameKeys: ReadonlySet<string>,
  suggestedPaths: readonly string[] | undefined,
  hideSystem: boolean,
  limit = 80,
): { suggested: string[]; others: string[] } {
  const address = isAds && previousDeviceId === undefined ? tag.address?.ads : tag.sourceMeta
  if (!address) return { suggested: [], others: [] }
  const oldTypeKey = adsTypeKey(address.rawType, 'stringLength' in address ? address.stringLength : undefined)
  if (!oldTypeKey) return { suggested: [], others: [] }

  const suggestedSet = new Set((suggestedPaths ?? []).map(normalizeAdsSymbolKey))
  const suggested: string[] = []
  const others: string[] = []

  const isEligible = (entry: SnapshotTreeEntry): boolean => {
    if (entry.node.hasChildren || !entry.node.canBind) return false
    if (hideSystem && entry.node.isSystem) return false
    if (entry.typeKey !== oldTypeKey || entry.node.hmiType !== tag.dataType) return false
    if (existingOriginKeys.has(entry.key) || occupiedTargetKeys.has(entry.key) || usedRenameKeys.has(entry.key)) {
      return false
    }
    return true
  }

  for (const rawPath of suggestedPaths ?? []) {
    const entry = index.entries.get(normalizeAdsSymbolKey(rawPath))
    if (entry && isEligible(entry)) suggested.push(entry.node.symbolPath)
  }

  for (const entry of index.entries.values()) {
    if (others.length >= limit) break
    if (suggestedSet.has(entry.key)) continue
    if (isEligible(entry)) others.push(entry.node.symbolPath)
  }

  return { suggested, others }
}

export function twinCatOriginLabel(origin: TagSourceMeta['origin']): string {
  switch (origin) {
    case 'tmc': return 'TMC 编译文件'
    case 'tpy': return 'TPY 符号文件'
    case 'xml': return 'PLCopen XML'
    case 'source': return 'TwinCAT 源码'
    case 'ads-online': return '在线 ADS 快照'
  }
}
