import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, InputHTMLAttributes, ReactNode } from 'react'
import type {
  AdsSymbolNode,
  AdsTestRequest,
  DeviceDefinition,
  DeviceReadStatus,
  DiagnosticsReport,
  ScreenJson,
  TagDefinition,
  TagRefsResponse,
  TagsJson,
  TwinCatSnapshot,
} from '../../contracts'
import { IconFile, IconRefresh } from '../../app/icons'
import { SectionHint } from '../../components/SectionHint'
import { Tooltip } from '../../components/Tooltip'
import { DataSourceStatusLight } from '../DataSourceStatusLight'
import { sourceLabel } from '../dataSourceStatus'
import { SourceError } from '../SourceError'
import { adsNetIdError } from '../tagForm'
import { formatAdsTypeDisplay } from '../tagType'
import { computeVirtualWindow, formatAdsError, normalizeAdsSymbolKey } from './adsTree'
import { buildTwinCatSync } from './twinCatSync'
import {
  allGroupKeys,
  buildSnapshotTreeIndex,
  collectDescendantBindableLeaves,
  existingBoundKeysForDevice,
  flattenSnapshotTree,
  prepareFileSelection,
  prepareFolderSelection,
  snapshotGroupSelection,
  TWINCAT_FILE_ACCEPT,
  twinCatOriginLabel,
  validateScopedProject,
} from './twinCatSnapshotTree'
import type { FolderProjectScope, SnapshotFlatRow, SnapshotTreeIndex } from './twinCatSnapshotTree'
import { TwinCatSyncPanelDiff } from './TwinCatSyncPanelDiff'
import type { DiffFilter, TagRefsLookup } from './TwinCatSyncPanelDiff'
import './import.css'
import './twinCatSyncPanel.css'

export const TWINCAT_SYNC_LABEL = 'TwinCAT 工程'

type EligibleDevice = Extract<DeviceDefinition, { protocol: 'beckhoff-ads' | 'simulator' }>

const TREE_ROW_HEIGHT = 32
const TREE_VIEWPORT_HEIGHT = 380
const TREE_OVERSCAN = 8

const FOLDER_INPUT_ATTRS = {
  webkitdirectory: '',
  directory: '',
} as unknown as InputHTMLAttributes<HTMLInputElement>

function isAbortError(cause: unknown): boolean {
  if (cause instanceof DOMException) return cause.name === 'AbortError'
  return Boolean(cause && typeof cause === 'object' && (cause as { name?: unknown }).name === 'AbortError')
}

function isEligibleDevice(device: DeviceDefinition): device is EligibleDevice {
  return device.protocol === 'beckhoff-ads' || device.protocol === 'simulator'
}

function targetKey(device: EligibleDevice | null): string {
  return device?.protocol === 'beckhoff-ads'
    ? JSON.stringify([device.id, device.ads.amsNetId, device.ads.adsPort])
    : JSON.stringify([device?.id])
}

function adsTargetError(device: Extract<DeviceDefinition, { protocol: 'beckhoff-ads' }>): string | null {
  const netError = adsNetIdError(device.ads.amsNetId)
  if (netError) return `数据源「${device.id}」的 ADS 目标无效：${netError}`
  if (!Number.isInteger(device.ads.adsPort) || device.ads.adsPort < 1 || device.ads.adsPort > 65535) {
    return `数据源「${device.id}」的 ADS 端口无效，须为 1 到 65535 的整数。`
  }
  return null
}

function defaultSelectedForSnapshot(
  index: SnapshotTreeIndex,
  tags: readonly TagDefinition[],
  device: EligibleDevice,
  previousDeviceId: string,
  hideSystem: boolean,
): Set<string> {
  const boundKeys = existingBoundKeysForDevice(
    tags,
    device.id,
    device.protocol === 'beckhoff-ads',
    previousDeviceId || undefined,
  )
  const next = new Set<string>()
  for (const key of boundKeys) {
    const entry = index.entries.get(key)
    if (!entry || entry.node.hasChildren || !entry.node.canBind) continue
    if (hideSystem && entry.node.isSystem) continue
    next.add(key)
  }
  return next
}

function formatApplySummary(rows: readonly { status: string; changed: boolean }[]): string {
  let added = 0
  let renamed = 0
  let updated = 0
  let markedMissing = 0
  for (const row of rows) {
    if (!row.changed) continue
    if (row.status === 'new') added += 1
    else if (row.status === 'renamed') renamed += 1
    else if (row.status === 'updated') updated += 1
    else if (row.status === 'missing') markedMissing += 1
  }
  const parts: string[] = []
  if (added > 0) parts.push(`新增 ${added} 条`)
  if (updated > 0) parts.push(`更新 ${updated} 条`)
  if (renamed > 0) parts.push(`改名关联 ${renamed} 条`)
  if (markedMissing > 0) parts.push(`标记缺失 ${markedMissing} 条`)
  return parts.length > 0
    ? `TwinCAT 工程同步已应用到草稿（${parts.join('、')}）`
    : 'TwinCAT 工程同步已应用到草稿'
}

export interface TwinCatSyncPanelProps {
  catalog: TagsJson
  initialDeviceId?: string | null
  lockedDeviceId?: string
  readings?: readonly DeviceReadStatus[]
  unsavedDeviceIds?: readonly string[]
  draftScreen?: ScreenJson
  readTwinCatFiles: (files: readonly File[], signal: AbortSignal) => Promise<TwinCatSnapshot>
  readAdsSnapshot?: (body: AdsTestRequest, signal: AbortSignal) => Promise<TwinCatSnapshot>
  validate: (catalog: TagsJson, signal: AbortSignal) => Promise<DiagnosticsReport>
  getRefs?: (tagId: string, signal?: AbortSignal) => Promise<TagRefsResponse>
  onApply: (catalog: TagsJson, summary: string) => void
  onCancel: () => void
}

/** TwinCAT 离线工程（.tmc/.tpy/PLCopen XML/源码）与在线 ADS 快照变量树及非破坏性变更核对面板。 */
export function TwinCatSyncPanel(props: TwinCatSyncPanelProps) {
  const latest = useRef(props)
  latest.current = props

  const eligibleDevices = useMemo(
    () => props.catalog.devices.filter((device): device is EligibleDevice =>
      isEligibleDevice(device) && (!props.lockedDeviceId || device.id === props.lockedDeviceId)),
    [props.catalog.devices, props.lockedDeviceId],
  )

  const [deviceId, setDeviceId] = useState<string | null>(() => {
    if (props.initialDeviceId && eligibleDevices.some(item => item.id === props.initialDeviceId)) {
      return props.initialDeviceId
    }
    return eligibleDevices[0]?.id ?? null
  })

  const device = useMemo(() => {
    if (deviceId) {
      const matched = eligibleDevices.find(item => item.id === deviceId)
      if (matched) return matched
    }
    if (props.initialDeviceId) {
      const initial = eligibleDevices.find(item => item.id === props.initialDeviceId)
      if (initial) return initial
    }
    return eligibleDevices[0] ?? null
  }, [eligibleDevices, deviceId, props.initialDeviceId])

  const simulatorDevices = useMemo(() => {
    return props.catalog.devices
      .filter(item => item.protocol === 'simulator')
      .map(sim => ({
        device: sim,
        twinCatTagCount: props.catalog.tags.filter(tag => tag.deviceId === sim.id && Boolean(tag.sourceMeta?.symbolPath)).length,
      }))
  }, [props.catalog.devices, props.catalog.tags])

  const [previousDeviceId, setPreviousDeviceId] = useState('')
  const [defaultGroup, setDefaultGroup] = useState('')

  const target = targetKey(device)
  const currentTarget = useRef(target)
  const [loaded, setLoaded] = useState<{
    snapshot: TwinCatSnapshot
    onlineTarget?: string
    loadedAt: string
    label: string
    skippedNote: string
  } | null>(null)
  const snapshot = loaded && (!loaded.onlineTarget || loaded.onlineTarget === target) ? loaded.snapshot : null
  const [lastUpload, setLastUpload] = useState<{ files: File[]; label: string } | null>(null)
  const [pendingProjects, setPendingProjects] = useState<{ folderLabel: string; projects: FolderProjectScope[]; skippedCount: number } | null>(null)
  const [selectedProjectId, setSelectedProjectId] = useState('')

  const [loadLoading, setLoadLoading] = useState(false)
  const [loadKind, setLoadKind] = useState<'files' | 'online' | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [searchQuery, setSearchQuery] = useState('')
  const [hideSystem, setHideSystem] = useState(true)
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [manualSelection, setManualSelection] = useState<ReadonlySet<string> | null>(null)
  const [scrollTop, setScrollTop] = useState(0)

  const [renames, setRenames] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [markMissingIds, setMarkMissingIds] = useState<ReadonlySet<string>>(() => new Set())
  const [diffFilter, setDiffFilter] = useState<DiffFilter>('all')
  const [diffPage, setDiffPage] = useState(1)

  const [refsByTagId, setRefsByTagId] = useState<Record<string, TagRefsLookup>>({})
  const [validateLoading, setValidateLoading] = useState(false)
  const [validateReport, setValidateReport] = useState<DiagnosticsReport | null>(null)
  const [applyError, setApplyError] = useState<string | null>(null)

  const alive = useRef(true)
  const treeScrollRef = useRef<HTMLDivElement>(null)
  const loadAbort = useRef<AbortController | null>(null)
  const loadEpoch = useRef(0)
  const validateAbort = useRef<AbortController | null>(null)
  const validateEpoch = useRef(0)
  const refsAborts = useRef(new Map<string, AbortController>())
  const refsEpoch = useRef(0)
  const activeReview = useRef<ReturnType<typeof buildTwinCatSync> | null>(null)

  function abortLoad(): void {
    loadEpoch.current += 1
    loadAbort.current?.abort()
    loadAbort.current = null
    setLoadLoading(false)
    setLoadKind(null)
  }

  function abortValidation(): void {
    validateEpoch.current += 1
    validateAbort.current?.abort()
    validateAbort.current = null
    setValidateLoading(false)
    setValidateReport(null)
    setApplyError(null)
  }

  function abortAllRefs(): void {
    refsEpoch.current += 1
    for (const controller of refsAborts.current.values()) controller.abort()
    refsAborts.current.clear()
    setRefsByTagId({})
  }

  function resetReview(): void {
    activeReview.current = null
    abortValidation()
    abortAllRefs()
    setManualSelection(null)
    setRenames(new Map())
    setMarkMissingIds(new Set())
    setDiffFilter('all')
    setDiffPage(1)
  }

  function discardSource(): void {
    abortLoad()
    resetReview()
    setLoaded(null)
    setLoadError(null)
    setLastUpload(null)
    setPendingProjects(null)
    setSelectedProjectId('')
    setSearchQuery('')
    setExpandedKeys(new Set())
    resetScroll()
  }

  function changeTarget(next: string): void {
    if (currentTarget.current === next) return
    currentTarget.current = next
    abortLoad()
    resetReview()
    setLoadError(null)
    setPreviousDeviceId('')
    // 离线文件可以换目标重新核对。在线结果只属于发起请求的设备和地址。
    setLoaded(current => current?.onlineTarget ? null : current)
  }

  function resetScroll(): void {
    setScrollTop(0)
    if (treeScrollRef.current) treeScrollRef.current.scrollTop = 0
  }

  useLayoutEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      loadEpoch.current += 1
      loadAbort.current?.abort()
      loadAbort.current = null
      validateEpoch.current += 1
      validateAbort.current?.abort()
      validateAbort.current = null
      refsEpoch.current += 1
      for (const controller of refsAborts.current.values()) controller.abort()
      refsAborts.current.clear()
    }
  }, [])

  // 外部草稿变更时撤销在途校验与引用缓存，防止旧结果误用。
  useLayoutEffect(() => {
    abortValidation()
    abortAllRefs()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.catalog])

  // 外部锁定设备、删除设备或修改 ADS 地址也会改变实际目标。
  useLayoutEffect(() => {
    changeTarget(target)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target])

  // 若目标数据源从 ADS 切回模拟器或被移除，自动清除不适用的迁移选项。
  useLayoutEffect(() => {
    if (previousDeviceId && (device?.protocol !== 'beckhoff-ads'
      || !simulatorDevices.some(item => item.device.id === previousDeviceId))) {
      handleChangePreviousDevice('')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device, previousDeviceId, simulatorDevices])

  const treeIndex = useMemo(
    () => (snapshot ? buildSnapshotTreeIndex(snapshot) : null),
    [snapshot],
  )

  const existingTagsById = useMemo(() => {
    const map = new Map<string, TagDefinition>()
    for (const tag of props.catalog.tags) map.set(tag.id, tag)
    return map
  }, [props.catalog.tags])

  const activePreviousId = device?.protocol === 'beckhoff-ads' && previousDeviceId ? previousDeviceId : undefined

  // 读取返回时使用当前迁移来源，不沿用发起请求时的选择。
  const selectedKeys = useMemo(() => manualSelection ?? (treeIndex && device
    ? defaultSelectedForSnapshot(treeIndex, props.catalog.tags, device, activePreviousId ?? '', hideSystem)
    : new Set<string>()), [manualSelection, treeIndex, props.catalog.tags, device, activePreviousId, hideSystem])

  function setSelectedKeys(update: (prev: ReadonlySet<string>) => ReadonlySet<string>): void {
    setManualSelection(prev => update(prev ?? selectedKeys))
  }

  const existingOriginKeys = useMemo(
    () => (device
      ? existingBoundKeysForDevice(
        props.catalog.tags,
        device.id,
        device.protocol === 'beckhoff-ads',
        activePreviousId,
      )
      : new Set<string>()),
    [props.catalog.tags, device, activePreviousId],
  )

  const occupiedTargetKeys = useMemo(() => {
    const set = new Set<string>()
    if (!device || device.protocol !== 'beckhoff-ads') return set
    for (const tag of props.catalog.tags) {
      if (tag.deviceId === device.id && tag.address?.ads?.symbolPath) {
        set.add(normalizeAdsSymbolKey(tag.address.ads.symbolPath))
      }
    }
    return set
  }, [props.catalog.tags, device])

  const flatRows = useMemo(
    () => (treeIndex ? flattenSnapshotTree(treeIndex, expandedKeys, hideSystem, searchQuery) : []),
    [treeIndex, expandedKeys, hideSystem, searchQuery],
  )

  const virtualWindow = useMemo(
    () => computeVirtualWindow(flatRows.length, scrollTop, TREE_VIEWPORT_HEIGHT, TREE_ROW_HEIGHT, TREE_OVERSCAN),
    [flatRows.length, scrollTop],
  )
  const visibleRows = flatRows.slice(virtualWindow.startIndex, virtualWindow.endIndex)

  const selectableVisibleKeys = useMemo(() => {
    const searching = searchQuery.trim().length > 0
    const keys: string[] = []
    for (const row of flatRows) {
      if (row.node.hasChildren || !row.node.canBind) continue
      if (searching && !row.directMatch) continue
      keys.push(row.key)
    }
    return keys
  }, [flatRows, searchQuery])

  const selectedPaths = useMemo(() => {
    if (!treeIndex) return []
    const paths: string[] = []
    for (const key of selectedKeys) {
      const entry = treeIndex.entries.get(key)
      if (entry && !entry.node.hasChildren) paths.push(entry.node.symbolPath)
    }
    return paths
  }, [treeIndex, selectedKeys])

  const renameList = useMemo(
    () => Array.from(renames, ([tagId, symbolPath]) => ({ tagId, symbolPath })),
    [renames],
  )
  const markMissingList = useMemo(() => Array.from(markMissingIds), [markMissingIds])

  const syncResult = useMemo(() => {
    if (!snapshot || !device) return null
    return buildTwinCatSync(props.catalog, snapshot, {
      deviceId: device.id,
      previousDeviceId: activePreviousId,
      defaultGroup: defaultGroup.trim() || undefined,
      selectedPaths,
      renames: renameList,
      markMissingIds: markMissingList,
      now: loaded?.loadedAt,
    })
  }, [
    props.catalog,
    snapshot,
    device,
    activePreviousId,
    defaultGroup,
    selectedPaths,
    renameList,
    markMissingList,
    loaded,
  ])

  // 已移除的按钮即使迟到触发，也不能再发起校验或查询。
  useLayoutEffect(() => {
    activeReview.current = syncResult
    return () => { activeReview.current = null }
  }, [syncResult])

  function applyLoadedSnapshot(
    next: TwinCatSnapshot,
    label: string,
    skippedCount = 0,
    onlineTarget?: string,
  ): void {
    const nextIndex = buildSnapshotTreeIndex(next)
    setLoaded({
      snapshot: next,
      onlineTarget,
      loadedAt: new Date().toISOString(),
      label,
      skippedNote: skippedCount > 0 ? `已忽略 ${skippedCount} 个编译产物或无关文件` : '',
    })
    resetScroll()
    setExpandedKeys(new Set(nextIndex.roots.length === 1 ? nextIndex.roots : []))
  }

  function startUploadFiles(files: File[], label: string, skippedCount: number): void {
    discardSource()
    const epoch = loadEpoch.current
    const controller = new AbortController()
    loadAbort.current = controller
    setLoadLoading(true)
    setLoadKind('files')
    setLastUpload({ files, label })

    let pending: Promise<TwinCatSnapshot>
    try {
      pending = latest.current.readTwinCatFiles(files, controller.signal)
    } catch (cause) {
      if (loadAbort.current === controller) loadAbort.current = null
      if (alive.current && loadEpoch.current === epoch) {
        setLoadLoading(false)
        setLoadKind(null)
        setLoadError(formatAdsError(cause))
      }
      return
    }

    void pending.then((result) => {
      if (!alive.current || controller.signal.aborted || loadEpoch.current !== epoch) return
      if (loadAbort.current === controller) loadAbort.current = null
      setLoadLoading(false)
      setLoadKind(null)
      applyLoadedSnapshot(result, label, skippedCount)
    }, (cause: unknown) => {
      if (!alive.current || controller.signal.aborted || loadEpoch.current !== epoch) return
      if (loadAbort.current === controller) loadAbort.current = null
      setLoadLoading(false)
      setLoadKind(null)
      if (!isAbortError(cause)) setLoadError(formatAdsError(cause))
    })
  }

  function handleSelectFiles(event: ChangeEvent<HTMLInputElement>, folder = false): void {
    const list = event.target.files ? Array.from(event.target.files) : []
    // 清空原生输入值，确保重选同名文件也能触发重新解析；取消选择则保留当前结果。
    event.target.value = ''
    if (list.length === 0) return
    const prepared = folder ? prepareFolderSelection(list) : prepareFileSelection(list)
    if (prepared.kind === 'ready') {
      startUploadFiles(prepared.files, prepared.label, prepared.skippedCount)
      return
    }
    discardSource()
    if (prepared.kind === 'error') {
      setLoadError(prepared.message)
      return
    }
    setPendingProjects(prepared)
    setSelectedProjectId(prepared.projects[0]?.id ?? '')
  }

  function confirmProjectScope(): void {
    if (!pendingProjects) return
    const scope = pendingProjects.projects.find(item => item.id === selectedProjectId) ?? pendingProjects.projects[0]
    if (!scope) return
    const prepared = validateScopedProject(scope)
    if (prepared.kind === 'error') {
      setLoadError(prepared.message)
      return
    }
    if (prepared.kind === 'ready') {
      startUploadFiles(prepared.files, prepared.label, pendingProjects.skippedCount)
    }
  }

  function startOnlineCheck(): void {
    if (!device || device.protocol !== 'beckhoff-ads' || !latest.current.readAdsSnapshot) return
    discardSource()
    const targetError = adsTargetError(device)
    if (targetError) {
      setLoadError(targetError)
      return
    }
    const epoch = loadEpoch.current
    const controller = new AbortController()
    loadAbort.current = controller
    setLoadLoading(true)
    setLoadKind('online')

    const body: AdsTestRequest = {
      amsNetId: device.ads.amsNetId,
      adsPort: device.ads.adsPort,
      ...(device.ads.timeoutMs !== undefined ? { timeoutMs: device.ads.timeoutMs } : {}),
    }
    const label = `${device.id}（${device.ads.amsNetId}:${device.ads.adsPort}）`

    let pending: Promise<TwinCatSnapshot>
    try {
      pending = latest.current.readAdsSnapshot(body, controller.signal)
    } catch (cause) {
      if (loadAbort.current === controller) loadAbort.current = null
      if (alive.current && loadEpoch.current === epoch) {
        setLoadLoading(false)
        setLoadKind(null)
        setLoadError(formatAdsError(cause))
      }
      return
    }

    void pending.then((result) => {
      if (!alive.current || controller.signal.aborted || loadEpoch.current !== epoch) return
      if (loadAbort.current === controller) loadAbort.current = null
      setLoadLoading(false)
      setLoadKind(null)
      applyLoadedSnapshot(result, label, 0, target)
    }, (cause: unknown) => {
      if (!alive.current || controller.signal.aborted || loadEpoch.current !== epoch) return
      if (loadAbort.current === controller) loadAbort.current = null
      setLoadLoading(false)
      setLoadKind(null)
      if (!isAbortError(cause)) setLoadError(formatAdsError(cause))
    })
  }

  function handleChangeDevice(nextId: string): void {
    const nextDevice = eligibleDevices.find(item => item.id === nextId) ?? null
    changeTarget(targetKey(nextDevice))
    setDeviceId(nextId)
  }

  function handleChangePreviousDevice(nextPrevId: string): void {
    resetReview()
    setPreviousDeviceId(nextPrevId)
  }

  function toggleExpand(key: string): void {
    setExpandedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function pruneStaleRenames(nextSelected: ReadonlySet<string>): void {
    setRenames((prev) => {
      let changed = false
      const next = new Map<string, string>()
      for (const [tagId, symbolPath] of prev) {
        if (nextSelected.has(normalizeAdsSymbolKey(symbolPath))) {
          next.set(tagId, symbolPath)
        } else {
          changed = true
        }
      }
      return changed ? next : prev
    })
  }

  function toggleLeafSelection(node: AdsSymbolNode, checked: boolean): void {
    if (node.hasChildren || !node.canBind) return
    const key = normalizeAdsSymbolKey(node.symbolPath)
    abortValidation()
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (checked) next.add(key)
      else next.delete(key)
      if (!checked) pruneStaleRenames(next)
      return next
    })
  }

  function toggleGroupSelection(groupKey: string, currentlyCheckedOrMixed: boolean): void {
    if (!treeIndex) return
    const leaves = collectDescendantBindableLeaves(treeIndex, groupKey, hideSystem)
    if (leaves.length === 0) return
    abortValidation()
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (currentlyCheckedOrMixed) {
        for (const leafKey of leaves) next.delete(leafKey)
        pruneStaleRenames(next)
      } else {
        for (const leafKey of leaves) next.add(leafKey)
      }
      return next
    })
  }

  function handleToggleHideSystem(nextHide: boolean): void {
    if (!nextHide && treeIndex) setManualSelection(selectedKeys)
    setHideSystem(nextHide)
    resetScroll()
    if (nextHide && treeIndex) {
      abortValidation()
      setSelectedKeys((prev) => {
        const next = new Set<string>()
        for (const key of prev) {
          const entry = treeIndex.entries.get(key)
          if (entry && !entry.node.isSystem) next.add(key)
        }
        pruneStaleRenames(next)
        return next
      })
    }
  }

  function selectAllVisible(): void {
    if (selectableVisibleKeys.length === 0) return
    abortValidation()
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      for (const key of selectableVisibleKeys) next.add(key)
      return next
    })
  }

  function selectExistingBound(): void {
    if (!treeIndex || !device) return
    abortValidation()
    const existing = defaultSelectedForSnapshot(treeIndex, props.catalog.tags, device, activePreviousId ?? '', hideSystem)
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      for (const key of existing) next.add(key)
      return next
    })
  }

  function clearSelected(): void {
    abortValidation()
    setManualSelection(new Set())
    setRenames(new Map())
  }

  function handleAssignRename(tagId: string, symbolPath: string): void {
    const key = normalizeAdsSymbolKey(symbolPath)
    abortValidation()
    setSelectedKeys((prev) => {
      if (prev.has(key)) return prev
      const next = new Set(prev)
      next.add(key)
      return next
    })
    setMarkMissingIds((prev) => {
      if (!prev.has(tagId)) return prev
      const next = new Set(prev)
      next.delete(tagId)
      return next
    })
    setRenames((prev) => {
      const next = new Map(prev)
      next.set(tagId, symbolPath)
      return next
    })
  }

  function handleClearRename(tagId: string): void {
    abortValidation()
    setRenames((prev) => {
      if (!prev.has(tagId)) return prev
      const next = new Map(prev)
      next.delete(tagId)
      return next
    })
  }

  function handleToggleMarkMissing(tagId: string, checked: boolean): void {
    abortValidation()
    setMarkMissingIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(tagId)
      else next.delete(tagId)
      return next
    })
    if (checked) {
      setRenames((prev) => {
        if (!prev.has(tagId)) return prev
        const next = new Map(prev)
        next.delete(tagId)
        return next
      })
    }
  }

  function checkTagRefs(tagId: string): void {
    const getRefs = latest.current.getRefs
    if (!getRefs || !syncResult || activeReview.current !== syncResult) return
    if (refsAborts.current.has(tagId)) return
    const epoch = refsEpoch.current
    const controller = new AbortController()
    refsAborts.current.set(tagId, controller)
    setRefsByTagId(prev => ({
      ...prev,
      [tagId]: { loading: true, data: prev[tagId]?.data ?? null, error: null },
    }))
    let pending: Promise<TagRefsResponse>
    try {
      pending = getRefs(tagId, controller.signal)
    } catch (cause) {
      if (refsAborts.current.get(tagId) === controller) refsAborts.current.delete(tagId)
      if (alive.current && refsEpoch.current === epoch) {
        setRefsByTagId(prev => ({
          ...prev,
          [tagId]: { loading: false, data: prev[tagId]?.data ?? null, error: `核对失败：${formatAdsError(cause)}` },
        }))
      }
      return
    }
    void pending.then((data) => {
      if (refsAborts.current.get(tagId) === controller) refsAborts.current.delete(tagId)
      if (!alive.current || controller.signal.aborted || refsEpoch.current !== epoch) return
      setRefsByTagId(prev => ({ ...prev, [tagId]: { loading: false, data, error: null } }))
    }, (cause: unknown) => {
      if (refsAborts.current.get(tagId) === controller) refsAborts.current.delete(tagId)
      if (!alive.current || controller.signal.aborted || refsEpoch.current !== epoch) return
      setRefsByTagId(prev => ({
        ...prev,
        [tagId]: {
          loading: false,
          data: prev[tagId]?.data ?? null,
          error: isAbortError(cause) ? null : `核对失败：${formatAdsError(cause)}`,
        },
      }))
    })
  }

  function checkBatchRefs(tagIds: readonly string[]): void {
    for (const tagId of tagIds) checkTagRefs(tagId)
  }

  function applySync(): void {
    if (!snapshot || !device || !syncResult || activeReview.current !== syncResult) return
    const baseCatalog = latest.current.catalog
    const fresh = buildTwinCatSync(baseCatalog, snapshot, {
      deviceId: device.id,
      previousDeviceId: activePreviousId,
      defaultGroup: defaultGroup.trim() || undefined,
      selectedPaths,
      renames: renameList,
      markMissingIds: markMissingList,
      now: new Date().toISOString(),
    })
    if (fresh.errors.length > 0) {
      setApplyError(fresh.errors[0])
      return
    }
    if (!fresh.rows.some(row => row.changed)) {
      setApplyError('当前没有需要应用到草稿的变更。')
      return
    }

    abortValidation()
    const epoch = validateEpoch.current
    const controller = new AbortController()
    validateAbort.current = controller
    setValidateLoading(true)
    setValidateReport(null)
    setApplyError(null)

    let pending: Promise<DiagnosticsReport>
    try {
      pending = latest.current.validate(fresh.catalog, controller.signal)
    } catch (cause) {
      if (validateAbort.current === controller) validateAbort.current = null
      if (alive.current && validateEpoch.current === epoch) {
        setValidateLoading(false)
        setApplyError(`校验请求失败：${formatAdsError(cause)}`)
      }
      return
    }

    void pending.then((report) => {
      if (!alive.current || controller.signal.aborted || validateEpoch.current !== epoch) return
      validateAbort.current = null
      setValidateLoading(false)
      setValidateReport(report)
      if (!report.valid || report.errorCount > 0) {
        setApplyError('全表校验发现阻断错误，未应用到草稿。请修正后重试。')
        return
      }
      if (latest.current.catalog !== baseCatalog) {
        setApplyError('点表草稿在校验期间已更新，请重新核对后再应用。')
        return
      }
      latest.current.onApply(fresh.catalog, formatApplySummary(fresh.rows))
    }, (cause: unknown) => {
      if (!alive.current || controller.signal.aborted || validateEpoch.current !== epoch) return
      validateAbort.current = null
      setValidateLoading(false)
      if (!isAbortError(cause)) setApplyError(`校验请求失败：${formatAdsError(cause)}`)
    })
  }

  function renderTreeRow(row: SnapshotFlatRow, flatIndex: number): ReactNode {
    const { node, key } = row
    const isGroup = node.hasChildren
    const groupState = isGroup && treeIndex
      ? snapshotGroupSelection(treeIndex, key, selectedKeys, hideSystem)
      : null
    const checked = groupState ? groupState.checked : selectedKeys.has(key)
    const mixed = groupState?.mixed ?? false
    const bound = existingOriginKeys.has(key)
    const searching = searchQuery.trim().length > 0
    const typeText = node.canBind && node.hmiType
      ? formatAdsTypeDisplay(node.hmiType, node.rawType)
      : (node.rawType || (isGroup ? '分组' : '—'))

    return (
      <div
        key={key}
        className="hmi-ads-import__row"
        data-twincat-row="true"
        data-symbol-path={node.symbolPath}
        data-can-bind={!isGroup && node.canBind ? 'true' : 'false'}
        data-depth={row.depth}
        style={{
          top: flatIndex * TREE_ROW_HEIGHT,
          height: TREE_ROW_HEIGHT,
          paddingLeft: 8 + row.depth * 16,
        }}
      >
        {row.hasVisibleChildren ? (
          <Tooltip content={row.expanded ? '收起节点' : '展开节点'}>
            <button
              type="button"
              className="hmi-ads-import__toggle"
              aria-label={row.expanded ? `收起 ${node.symbolPath}` : `展开 ${node.symbolPath}`}
              aria-expanded={row.expanded}
              disabled={searching}
              onClick={() => toggleExpand(key)}
            >
              {row.expanded ? '▾' : '▸'}
            </button>
          </Tooltip>
        ) : <span className="hmi-ads-import__toggle-spacer" aria-hidden="true" />}

        <input
          type="checkbox"
          className="hmi-ads-import__checkbox"
          aria-label={`选择 ${node.symbolPath}`}
          checked={checked}
          aria-checked={mixed ? 'mixed' : checked}
          ref={(input) => { if (input) input.indeterminate = mixed }}
          disabled={isGroup ? (groupState?.selectableCount ?? 0) === 0 : !node.canBind}
          onChange={(event) => {
            if (isGroup) toggleGroupSelection(key, checked || mixed)
            else toggleLeafSelection(node, event.target.checked)
          }}
        />

        <Tooltip content={node.symbolPath}>
          <code className="hmi-ads-import__path">{node.symbolPath}</code>
        </Tooltip>

        {node.arrayBounds
          ? <span className="hmi-ads-import__badge" data-kind="array">{node.arrayBounds}</span>
          : null}

        <span
          className="hmi-ads-import__type"
          data-bindable={isGroup ? undefined : (node.canBind ? 'true' : 'false')}
        >
          {typeText}
        </span>

        {!isGroup && !node.canBind ? (
          <span className="hmi-ads-import__badge" data-kind="reject">不可直绑</span>
        ) : null}
        {!isGroup && !node.canBind && node.rejectReason ? (
          <span className="hmi-ads-import__reject" title={node.rejectReason}>{node.rejectReason}</span>
        ) : null}
        {bound ? <span className="hmi-ads-import__badge" data-kind="bound">已绑</span> : null}
        {node.isSystem ? <span className="hmi-ads-import__badge">系统</span> : null}
        {node.comment ? (
          <span className="hmi-ads-import__comment" title={node.comment}>{node.comment}</span>
        ) : null}
      </div>
    )
  }

  if (!device) {
    return (
      <section className="hmi-tc-sync" aria-label={TWINCAT_SYNC_LABEL}>
        <div className="hmi-alert hmi-alert--warn hmi-alert--inline hmi-ads-import__empty" role="status">
          <p>请先在「数据源」页添加倍福 ADS 数据源或模拟器。</p>
        </div>
        <footer className="hmi-tag-import__foot">
          <div className="hmi-tag-import__actions">
            <button type="button" className="hmi-btn" onClick={() => latest.current.onCancel()}>取消</button>
          </div>
        </footer>
      </section>
    )
  }

  const isAdsTarget = device.protocol === 'beckhoff-ads'
  const canOnlineCheck = isAdsTarget && Boolean(props.readAdsSnapshot)
  const isUnconfirmedSource = Boolean(
    snapshot && (
      !snapshot.complete
      || snapshot.warnings.length > 0
      || snapshot.origin === 'source'
      || snapshot.origin === 'xml'
      || (snapshot.origin === 'ads-online' && snapshot.symbolVersion == null)
    ),
  )

  return (
    <section className="hmi-tc-sync" aria-label={TWINCAT_SYNC_LABEL}>
      <div className="hmi-ads-import__device-bar hmi-tc-sync__top-bar">
        <div className="hmi-tc-sync__target-group">
          {eligibleDevices.length > 1 && !props.lockedDeviceId ? (
            <label className="hmi-ads-import__device-select">
              <span className="hmi-form__label">目标数据源</span>
              <select
                className="hmi-input"
                aria-label="目标数据源"
                value={device.id}
                onChange={event => handleChangeDevice(event.target.value)}
              >
                {eligibleDevices.map(item => (
                  <option key={item.id} value={item.id}>{sourceLabel(item)}</option>
                ))}
              </select>
            </label>
          ) : (
            <strong>目标数据源：{sourceLabel(device)}</strong>
          )}
          {isAdsTarget ? (
            <DataSourceStatusLight
              device={device}
              unsaved={props.unsavedDeviceIds?.includes(device.id)}
              reading={props.readings?.find(item => item.deviceId === device.id)}
            />
          ) : (
            <span className="hmi-ads-import__badge">模拟目标 · 仅离线文件</span>
          )}
        </div>

        <div className="hmi-tc-sync__source-actions">
          <span className="hmi-section-title">
            来源文件
            <SectionHint
              label="来源文件"
              content="支持单选 .tmc、.tpy、PLCopen XML，或多选/按文件夹读取 .plcproj 与 .TcGVL/.TcPOU/.TcDUT 源码。文件夹模式只上传允许的源码文件，选择文件不会连接 PLC。"
            />
          </span>
          <label className="hmi-btn hmi-btn--outline hmi-tag-import__file">
            <IconFile size={15} />
            选择工程文件
            <input
              type="file"
              multiple
              accept={TWINCAT_FILE_ACCEPT}
              aria-label="选择 TwinCAT 文件"
              onChange={handleSelectFiles}
            />
          </label>
          <label className="hmi-btn hmi-btn--outline hmi-tag-import__file">
            <IconFile size={15} />
            选择源码文件夹
            <input
              type="file"
              multiple
              aria-label="选择 TwinCAT 源码文件夹"
              {...FOLDER_INPUT_ATTRS}
              onChange={event => handleSelectFiles(event, true)}
            />
          </label>
          <Tooltip
            content={canOnlineCheck
              ? '主动向所选 ADS 设备读取一次完整符号快照用于核对'
              : '仅倍福 ADS 目标支持主动在线核对；模拟数据源不能发起在线操作'}
          >
            <button
              type="button"
              className="hmi-btn"
              disabled={!canOnlineCheck || loadLoading}
              onClick={startOnlineCheck}
            >
              <IconRefresh size={14} />
              {loadLoading && loadKind === 'online' ? '正在核对 PLC…' : '与 PLC 核对'}
            </button>
          </Tooltip>
          {loadLoading ? (
            <button
              type="button"
              className="hmi-btn hmi-btn--tiny"
              onClick={abortLoad}
            >
              取消读取
            </button>
          ) : lastUpload && snapshot?.origin !== 'ads-online' ? (
            <button
              type="button"
              className="hmi-btn hmi-btn--tiny"
              onClick={() => startUploadFiles(lastUpload.files, lastUpload.label, 0)}
            >
              重新解析文件
            </button>
          ) : null}
        </div>
      </div>

      {pendingProjects ? (
        <div className="hmi-alert hmi-alert--warn hmi-alert--inline hmi-tc-sync__project-picker" role="status">
          <span>文件夹「{pendingProjects.folderLabel}」包含 {pendingProjects.projects.length} 个 PLC 工程，请先选定范围：</span>
          <select
            className="hmi-input"
            aria-label="选择 PLC 工程范围"
            value={selectedProjectId}
            onChange={event => setSelectedProjectId(event.target.value)}
          >
            {pendingProjects.projects.map(project => (
              <option key={project.id} value={project.id}>
                {project.label}（{project.files.length} 个源码文件）
              </option>
            ))}
          </select>
          <button type="button" className="hmi-btn hmi-btn--primary hmi-btn--tiny" onClick={confirmProjectScope}>
            解析所选工程
          </button>
          <button type="button" className="hmi-btn hmi-btn--tiny" onClick={() => setPendingProjects(null)}>
            取消
          </button>
        </div>
      ) : null}

      {loadError ? (
        <div className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">
          <SourceError detail={loadError} />
        </div>
      ) : null}

      {snapshot && loaded ? (
        <div className="hmi-tc-sync__meta-bar" role="status">
          <span className="hmi-ads-import__badge" data-kind="array">{twinCatOriginLabel(snapshot.origin)}</span>
          <strong className="hmi-tc-sync__meta-source" title={loaded.label}>{loaded.label}</strong>
          {snapshot.plcProject ? <span className="hmi-muted">工程：{snapshot.plcProject}</span> : null}
          {snapshot.symbolVersion != null ? (
            <span className="hmi-muted tabular-nums">符号版本：{snapshot.symbolVersion}</span>
          ) : null}
          {treeIndex ? (
            <span className="hmi-muted tabular-nums">
              工程变量 {treeIndex.userLeafCount} · 系统项 {treeIndex.systemLeafCount}
            </span>
          ) : null}
          {loaded.skippedNote ? <span className="hmi-muted">{loaded.skippedNote}</span> : null}
        </div>
      ) : null}

      {isUnconfirmedSource && snapshot ? (
        <div className="hmi-alert hmi-alert--warn hmi-alert--inline hmi-tc-sync__unconfirmed" role="status">
          <span><strong>来源未完整确认。</strong> 仍可导入新变量。未找到的旧变量会保留，并显示为「无法确认」。</span>
          {snapshot.warnings.length > 0 ? (
            <details>
              <summary>查看读取提示（{snapshot.warnings.length}）</summary>
              <ul className="hmi-tag-import__list">
                {snapshot.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}

      <div className="hmi-tc-sync__layout">
        <section className="hmi-ads-import__panel hmi-tc-sync__tree-panel" aria-label="TwinCAT 变量树">
          <div className="hmi-tc-sync__panel-head">
            <span className="hmi-section-title">
              变量树
              <SectionHint
                label="变量树"
                content="支持按完整路径、原始类型或注释搜索。默认隐藏系统变量；树折叠时可直接勾选顶层分组批量选择整组变量，或展开后再逐项勾选。"
              />
            </span>
            <span className="hmi-muted tabular-nums" role="status">
              已选 {selectedKeys.size} 个变量
              {treeIndex ? ` · 当前显示 ${flatRows.length} 行` : ''}
            </span>
          </div>

          <div className="hmi-tc-sync__tree-controls">
            <div className="hmi-ads-import__query">
              <input
                type="search"
                className="hmi-input hmi-ads-import__search"
                aria-label="搜索 TwinCAT 变量"
                placeholder="按完整路径、原始类型或注释搜索"
                value={searchQuery}
                disabled={!snapshot}
                onChange={(event) => {
                  setSearchQuery(event.target.value)
                  resetScroll()
                }}
              />
              {searchQuery ? (
                <button
                  type="button"
                  className="hmi-btn hmi-btn--tiny"
                  onClick={() => {
                    setSearchQuery('')
                    resetScroll()
                  }}
                >
                  清空搜索
                </button>
              ) : null}
            </div>
            <label className="hmi-tagmanager__check">
              <input
                type="checkbox"
                aria-label="隐藏系统变量"
                checked={hideSystem}
                onChange={event => handleToggleHideSystem(event.target.checked)}
              />
              隐藏系统变量
            </label>
          </div>

          <div className="hmi-ads-import__tree-toolbar">
            <button
              type="button"
              className="hmi-btn hmi-btn--tiny"
              disabled={!snapshot || selectableVisibleKeys.length === 0}
              onClick={selectAllVisible}
            >
              {searchQuery.trim() ? '全选搜索结果' : '全选可见变量'}
            </button>
            {existingOriginKeys.size > 0 ? (
              <button
                type="button"
                className="hmi-btn hmi-btn--tiny"
                disabled={!snapshot}
                onClick={selectExistingBound}
              >
                勾选已有变量
              </button>
            ) : null}
            <button
              type="button"
              className="hmi-btn hmi-btn--tiny"
              disabled={selectedKeys.size === 0}
              onClick={clearSelected}
            >
              清空已选
            </button>
            {treeIndex?.hasGroupNodes && !searchQuery.trim() ? (
              <>
                <button
                  type="button"
                  className="hmi-btn hmi-btn--tiny"
                  onClick={() => setExpandedKeys(allGroupKeys(treeIndex, hideSystem))}
                >
                  展开全部
                </button>
                <button
                  type="button"
                  className="hmi-btn hmi-btn--tiny"
                  disabled={expandedKeys.size === 0}
                  onClick={() => {
                    setExpandedKeys(new Set())
                    resetScroll()
                  }}
                >
                  收起全部
                </button>
              </>
            ) : null}
          </div>

          <div
            ref={treeScrollRef}
            className="hmi-ads-import__tree-scroll"
            data-twincat-tree-scroll="true"
            style={{ height: TREE_VIEWPORT_HEIGHT }}
            onScroll={(event) => {
              const target = event.currentTarget ?? (event.target as { scrollTop?: number } | null)
              setScrollTop(target?.scrollTop ?? 0)
            }}
          >
            {loadLoading ? (
              <p className="hmi-muted hmi-ads-import__tree-empty" role="status">
                {loadKind === 'online' ? '正在从 PLC 读取完整符号快照…' : '正在解析 TwinCAT 工程文件…'}
              </p>
            ) : !snapshot ? (
              <p className="hmi-muted hmi-ads-import__tree-empty" role="status">
                请选择 .tmc/.tpy/PLCopen XML/源码文件、源码文件夹，或主动点击「与 PLC 核对」。
              </p>
            ) : flatRows.length === 0 ? (
              <p className="hmi-muted hmi-ads-import__tree-empty" role="status">
                {searchQuery.trim()
                  ? `没有匹配「${searchQuery.trim()}」的变量，请更换关键词或清空搜索。`
                  : '当前筛选条件下没有可显示的变量。'}
              </p>
            ) : (
              <div
                className="hmi-ads-import__tree-viewport"
                style={{ height: virtualWindow.totalHeight, position: 'relative' }}
              >
                {visibleRows.map((row, offset) => renderTreeRow(row, virtualWindow.startIndex + offset))}
              </div>
            )}
          </div>
        </section>

        <TwinCatSyncPanelDiff
          device={device}
          simulatorDevices={simulatorDevices}
          previousDeviceId={previousDeviceId}
          onPreviousDeviceChange={handleChangePreviousDevice}
          defaultGroup={defaultGroup}
          onDefaultGroupChange={(value) => {
            setDefaultGroup(value)
            abortValidation()
          }}
          snapshot={snapshot}
          treeIndex={treeIndex}
          hideSystem={hideSystem}
          existingTagsById={existingTagsById}
          existingOriginKeys={existingOriginKeys}
          occupiedTargetKeys={occupiedTargetKeys}
          syncResult={syncResult}
          renames={renames}
          markMissingIds={markMissingIds}
          onAssignRename={handleAssignRename}
          onClearRename={handleClearRename}
          onToggleMarkMissing={handleToggleMarkMissing}
          diffFilter={diffFilter}
          onDiffFilterChange={(next) => {
            setDiffFilter(next)
            setDiffPage(1)
          }}
          diffPage={diffPage}
          onDiffPageChange={setDiffPage}
          draftScreen={props.draftScreen}
          refsEnabled={Boolean(props.getRefs)}
          refsByTagId={refsByTagId}
          onCheckTagRefs={checkTagRefs}
          onCheckBatchRefs={checkBatchRefs}
          validateLoading={validateLoading}
          validateReport={validateReport}
          applyError={applyError}
          onApply={applySync}
        />
      </div>

      <footer className="hmi-tag-import__foot">
        <span className="hmi-muted">同步只写入点表草稿，不会自动保存或连接设备；请核对后在底部点击保存。</span>
        <div className="hmi-tag-import__actions">
          <button type="button" className="hmi-btn" onClick={() => latest.current.onCancel()}>取消</button>
        </div>
      </footer>
    </section>
  )
}
