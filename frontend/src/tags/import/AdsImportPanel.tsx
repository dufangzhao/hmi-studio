import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'
import type {
  AdsPreviewItem,
  AdsPreviewRequest,
  AdsPreviewResponse,
  AdsPreviewSummary,
  AdsSymbolNode,
  AdsSymbolsRequest,
  AdsSymbolsResponse,
  DeviceDefinition,
  DiagnosticsReport,
  TagsJson,
} from '../../contracts'
import { SectionHint } from '../../components/SectionHint'
import { Tooltip } from '../../components/Tooltip'
import { DataSourceStatusLight } from '../DataSourceStatusLight'
import { sourceLabel } from '../dataSourceStatus'
import { SourceError } from '../SourceError'
import type { DeviceReadStatus } from '../../contracts'
import { formatAdsTypeDisplay, tagTypeLabel } from '../tagType'
import { adsNetIdError } from '../tagForm'
import {
  ADS_READ_LABEL,
  computeVirtualWindow,
  AdsGroupLimit,
  groupSelection,
  isDescendant,
  readAdsGroup,
  flattenAdsTree,
  formatAdsError,
  mergeAdsCandidatesIntoCatalog,
  normalizeAdsSymbolKey,
  toAdsPreviewSelectedSymbol,
} from './adsTree'
import type { AdsTreeFlatRow } from './adsTree'
import './import.css'

type AdsDeviceDefinition = Extract<DeviceDefinition, { protocol: 'beckhoff-ads' }>

const TREE_ROW_HEIGHT = 32
const TREE_VIEWPORT_HEIGHT = 360
const TREE_OVERSCAN = 8
const NO_IMPORTABLE_VARIABLES = '所选变量的类型有冲突或不受支持。请重新选择。'

const PREVIEW_STATUS_LABEL: Record<AdsPreviewItem['status'], string> = {
  create: '新增',
  existing_preserved: '保留属性更新',
  type_conflict: '类型冲突（已阻断）',
  unsupported: '不支持',
}

const PRESERVED_FIELD_LABEL: Record<string, string> = {
  id: '变量编号',
  name: '中文名称',
  group: '分组',
  access: '读写权限',
  unit: '单位',
  format: '显示格式',
  initialValue: '初始值',
  initialQuality: '初始质量',
  alarm: '报警配置',
  history: '历史记录',
}

function isAbortError(cause: unknown): boolean {
  if (cause instanceof DOMException) return cause.name === 'AbortError'
  return Boolean(cause && typeof cause === 'object' && (cause as { name?: unknown }).name === 'AbortError')
}

function adsTargetValidationError(target: AdsDeviceDefinition): string | null {
  const error = adsNetIdError(target.ads.amsNetId)
  return error ? `数据源「${target.id}」的 ADS 目标无效：${error}` : null
}

export interface AdsImportPanelProps {
  catalog: TagsJson
  lockedDeviceId?: string
  readings?: readonly DeviceReadStatus[]
  unsavedDeviceIds?: readonly string[]
  embedded?: boolean
  initialDeviceId?: string | null
  fetchAdsSymbols: (body: AdsSymbolsRequest, signal: AbortSignal) => Promise<AdsSymbolsResponse>
  previewAdsImport: (body: AdsPreviewRequest, signal: AbortSignal) => Promise<AdsPreviewResponse>
  validate: (catalog: TagsJson, signal: AbortSignal) => Promise<DiagnosticsReport>
  onApply: (catalog: TagsJson, summary: AdsPreviewSummary) => void
  onCancel: () => void
}

/** 倍福 ADS 在线变量树浏览器、非破坏性导入预览与校验应用面板。 */
export function AdsImportPanel(props: AdsImportPanelProps) {
  const latest = useRef(props)
  latest.current = props

  const adsDevices = useMemo(
    () => props.catalog.devices.filter((device): device is AdsDeviceDefinition => device.protocol === 'beckhoff-ads'
      && (!props.lockedDeviceId || device.id === props.lockedDeviceId)),
    [props.catalog.devices, props.lockedDeviceId],
  )

  const [deviceId, setDeviceId] = useState<string | null>(() => {
    if (props.initialDeviceId && adsDevices.some((device) => device.id === props.initialDeviceId)) {
      return props.initialDeviceId
    }
    return adsDevices[0]?.id ?? null
  })
  const device = useMemo(() => {
    if (deviceId) {
      const matched = adsDevices.find((item) => item.id === deviceId)
      if (matched) return matched
    }
    if (props.initialDeviceId) {
      const initial = adsDevices.find((item) => item.id === props.initialDeviceId)
      if (initial) return initial
    }
    return adsDevices[0] ?? null
  }, [adsDevices, deviceId, props.initialDeviceId])

  const [excludeOverrides, setExcludeOverrides] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const effectiveExclude = device
    ? excludeOverrides.get(device.id) ?? device.ads.excludeSystemVars ?? true
    : true
  const [expandArrays, setExpandArrays] = useState(false)
  const [searchInput, setSearchInput] = useState('')
  const [activeSearch, setActiveSearch] = useState('')

  const [roots, setRoots] = useState<readonly AdsSymbolNode[]>([])
  const [childrenByPath, setChildrenByPath] = useState<ReadonlyMap<string, readonly AdsSymbolNode[]>>(() => new Map())
  const [expandedPaths, setExpandedPaths] = useState<ReadonlySet<string>>(() => new Set())
  const [loadingPaths, setLoadingPaths] = useState<ReadonlySet<string>>(() => new Set())
  const [errorByPath, setErrorByPath] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [truncatedPaths, setTruncatedPaths] = useState<ReadonlySet<string>>(() => new Set())
  const [meta, setMeta] = useState<AdsSymbolsResponse | null>(null)
  const [rootLoading, setRootLoading] = useState(false)
  const [rootError, setRootError] = useState<string | null>(null)

  const [selected, setSelected] = useState<ReadonlyMap<string, AdsSymbolNode>>(() => new Map())
  const [defaultGroup, setDefaultGroup] = useState('')
  const [preview, setPreview] = useState<AdsPreviewResponse | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [validateLoading, setValidateLoading] = useState(false)
  const [validateReport, setValidateReport] = useState<DiagnosticsReport | null>(null)
  const [applyError, setApplyError] = useState<string | null>(null)
  const [applied, setApplied] = useState(false)
  const [scrollTop, setScrollTop] = useState(0)

  const alive = useRef(true)
  const treeScrollRef = useRef<HTMLDivElement>(null)
  const rootAbort = useRef<AbortController | null>(null)
  const childAborts = useRef(new Map<string, AbortController>())
  const groupAbort = useRef<AbortController | null>(null)
  const [loadingGroup, setLoadingGroup] = useState<string | null>(null)
  const [groupError, setGroupError] = useState<ReactNode>(null)
  const treeEpoch = useRef(0)
  const previewAbort = useRef<AbortController | null>(null)
  const validateAbort = useRef<AbortController | null>(null)
  const previewEpoch = useRef(0)
  const validateEpoch = useRef(0)
  const previewBaseCatalog = useRef<TagsJson | null>(null)

  function abortChildRequests(): void {
    for (const controller of childAborts.current.values()) controller.abort()
    childAborts.current.clear()
  }

  function abortTreeRequests(): void {
    groupAbort.current?.abort()
    groupAbort.current = null
    treeEpoch.current += 1
    rootAbort.current?.abort()
    rootAbort.current = null
    abortChildRequests()
  }

  function abortAuxiliaryRequests(): void {
    previewEpoch.current += 1
    validateEpoch.current += 1
    previewAbort.current?.abort()
    previewAbort.current = null
    validateAbort.current?.abort()
    validateAbort.current = null
  }

  function resetPreviewState(): void {
    abortAuxiliaryRequests()
    previewBaseCatalog.current = null
    setPreview(null)
    setPreviewLoading(false)
    setPreviewError(null)
    setValidateLoading(false)
    setValidateReport(null)
    setApplyError(null)
    setApplied(false)
  }

  function invalidatePreview(): void {
    resetPreviewState()
  }

  function clearTreeState(): void {
    setRoots([])
    setChildrenByPath(new Map())
    setExpandedPaths(new Set())
    setLoadingPaths(new Set())
    setErrorByPath(new Map())
    setTruncatedPaths(new Set())
    setMeta(null)
    setRootLoading(false)
    setRootError(null)
  }

  function resetScroll(): void {
    setScrollTop(0)
    if (treeScrollRef.current) treeScrollRef.current.scrollTop = 0
  }

  function visibleNodes(response: AdsSymbolsResponse, exclude: boolean) {
    const nodes = Array.isArray(response.nodes) ? response.nodes : []
    return exclude ? nodes.filter(node => !node.isSystem) : nodes
  }

  function startRootQuery(target: AdsDeviceDefinition, search: string, exclude: boolean, expand: boolean): void {
    abortTreeRequests()
    setLoadingGroup(null)
    setGroupError(null)
    const epoch = treeEpoch.current
    resetScroll()
    setRootError(null)
    setRoots([])
    setChildrenByPath(new Map())
    setExpandedPaths(new Set())
    setLoadingPaths(new Set())
    setErrorByPath(new Map())
    setTruncatedPaths(new Set())
    setMeta(null)
    const targetError = adsTargetValidationError(target)
    if (targetError) {
      setRootLoading(false)
      setRootError(targetError)
      return
    }
    const controller = new AbortController()
    rootAbort.current = controller
    setRootLoading(true)

    const body: AdsSymbolsRequest = {
      amsNetId: target.ads.amsNetId,
      adsPort: target.ads.adsPort,
      excludeSystemVars: exclude,
      expandArrays: expand,
    }
    if (target.ads.timeoutMs !== undefined) body.timeoutMs = target.ads.timeoutMs
    if (search) body.search = search

    let pending: Promise<AdsSymbolsResponse>
    try {
      pending = latest.current.fetchAdsSymbols(body, controller.signal)
    } catch (cause) {
      if (rootAbort.current === controller) rootAbort.current = null
      if (alive.current && treeEpoch.current === epoch) {
        setRootLoading(false)
        setRootError(formatAdsError(cause))
      }
      return
    }
    void pending.then((response) => {
      if (!alive.current || controller.signal.aborted || treeEpoch.current !== epoch) return
      rootAbort.current = null
      setRoots(visibleNodes(response, exclude))
      setMeta(response)
      setRootLoading(false)
    }, (cause: unknown) => {
      if (!alive.current || controller.signal.aborted || isAbortError(cause) || treeEpoch.current !== epoch) return
      rootAbort.current = null
      setRootLoading(false)
      setRootError(formatAdsError(cause))
    })
  }

  function childQuery(target: AdsDeviceDefinition, parentPath: string): AdsSymbolsRequest {
    const { amsNetId, adsPort, timeoutMs } = target.ads
    return { amsNetId, adsPort, parentPath, excludeSystemVars: effectiveExclude, expandArrays,
      ...(timeoutMs === undefined ? {} : { timeoutMs }) }
  }

  async function selectGroup(node: AdsSymbolNode, clear: boolean) {
    if (!device || groupAbort.current || childAborts.current.size) return
    invalidatePreview()
    setGroupError(null)
    if (clear) {
      setSelected(prev => new Map([...prev].filter(([key]) => !isDescendant(key, node))))
      return
    }
    const controller = new AbortController()
    groupAbort.current = controller
    setLoadingGroup(node.symbolPath)
    try {
      const { loaded, leaves } = await readAdsGroup(node, childrenByPath, truncatedPaths, async (path) => {
        const reply = await latest.current.fetchAdsSymbols(childQuery(device, path), controller.signal)
        return { nodes: visibleNodes(reply, effectiveExclude), truncated: reply.truncated }
      }, controller.signal)
      if (controller.signal.aborted || !alive.current) return
      setChildrenByPath(loaded)
      // 搜索结果是扁平列表。整组读取的成员只用于勾选和判断分组状态。
      if (!activeSearch) setExpandedPaths(prev => new Set(prev).add(node.symbolPath))
      setErrorByPath(prev => new Map([...prev].filter(([path]) => !loaded.has(path))))
      setSelected(prev => new Map([...prev, ...leaves]))
      if (!leaves.size) setGroupError('此分组没有可读取的变量。')
    } catch (cause) {
      if (!controller.signal.aborted) {
        setGroupError(cause instanceof AdsGroupLimit ? cause.message : <SourceError detail={formatAdsError(cause)} />)
      }
    } finally {
      if (groupAbort.current === controller) {
        groupAbort.current = null
        setLoadingGroup(null)
      }
    }
  }

  function loadChildren(node: AdsSymbolNode): void {
    const target = device
    if (!target || !node.hasChildren) return
    const key = node.symbolPath
    if (childAborts.current.has(key)) return
    const targetError = adsTargetValidationError(target)
    if (targetError) {
      setErrorByPath((prev) => new Map(prev).set(key, targetError))
      return
    }
    const epoch = treeEpoch.current
    const controller = new AbortController()
    childAborts.current.set(key, controller)
    setLoadingPaths((prev) => {
      const next = new Set(prev)
      next.add(key)
      return next
    })
    setErrorByPath((prev) => {
      if (!prev.has(key)) return prev
      const next = new Map(prev)
      next.delete(key)
      return next
    })

    const body = childQuery(target, key)
    let pending: Promise<AdsSymbolsResponse>
    try {
      pending = latest.current.fetchAdsSymbols(body, controller.signal)
    } catch (cause) {
      if (childAborts.current.get(key) === controller) childAborts.current.delete(key)
      if (alive.current && treeEpoch.current === epoch) {
        setLoadingPaths((prev) => {
          const next = new Set(prev)
          next.delete(key)
          return next
        })
        setErrorByPath((prev) => new Map(prev).set(key, formatAdsError(cause)))
      }
      return
    }
    void pending.then((response) => {
      if (!alive.current || controller.signal.aborted || treeEpoch.current !== epoch) return
      if (childAborts.current.get(key) === controller) childAborts.current.delete(key)
      const children = visibleNodes(response, effectiveExclude)
      setChildrenByPath((prev) => {
        const next = new Map(prev)
        next.set(key, children)
        return next
      })
      setTruncatedPaths((prev) => {
        const next = new Set(prev)
        if (response.truncated) next.add(key)
        else next.delete(key)
        return next
      })
      setExpandedPaths((prev) => {
        if (prev.has(key)) return prev
        const next = new Set(prev)
        next.add(key)
        return next
      })
      setLoadingPaths((prev) => {
        const next = new Set(prev)
        next.delete(key)
        return next
      })
      setMeta((prev) => (prev
        ? { ...prev, adsState: response.adsState, symbolVersion: response.symbolVersion }
        : prev))
    }, (cause: unknown) => {
      if (!alive.current || controller.signal.aborted || isAbortError(cause) || treeEpoch.current !== epoch) return
      if (childAborts.current.get(key) === controller) childAborts.current.delete(key)
      setLoadingPaths((prev) => {
        const next = new Set(prev)
        next.delete(key)
        return next
      })
      setErrorByPath((prev) => {
        const next = new Map(prev)
        next.set(key, formatAdsError(cause))
        return next
      })
    })
  }

  function toggleNode(node: AdsSymbolNode): void {
    if (activeSearch) return
    if (!node.hasChildren) return
    const key = node.symbolPath
    if (expandedPaths.has(key)) {
      setExpandedPaths((prev) => {
        const next = new Set(prev)
        next.delete(key)
        return next
      })
      return
    }
    if (childrenByPath.has(key)) {
      setErrorByPath((prev) => {
        if (!prev.has(key)) return prev
        const next = new Map(prev)
        next.delete(key)
        return next
      })
      setExpandedPaths((prev) => {
        const next = new Set(prev)
        next.add(key)
        return next
      })
      return
    }
    loadChildren(node)
  }

  // 数据源切换时恢复默认查询设置；initialDeviceId 更新为另一台 ADS 数据源时同步选中。
  useEffect(() => {
    if (!props.initialDeviceId) return
    if (props.initialDeviceId === deviceId) return
    if (adsDevices.some((item) => item.id === props.initialDeviceId)) setDeviceId(props.initialDeviceId)
    // 只在初始目标变化时同步；用户手动切换数据源不应被覆盖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.initialDeviceId])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      abortTreeRequests()
      abortAuxiliaryRequests()
    }
    // 仅组件挂载/卸载时运行，清理所有在途请求。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useLayoutEffect(() => {
    if (!device) {
      abortTreeRequests()
      resetPreviewState()
      clearTreeState()
      setSelected(new Map())
      resetScroll()
      return
    }
    setSearchInput('')
    setActiveSearch('')
    setExpandArrays(false)
    setSelected(new Map())
    setDefaultGroup('')
    resetScroll()
    resetPreviewState()
    startRootQuery(device, '', effectiveExclude, false)
    return () => {
      // 切换数据源或卸载：中止旧请求并令其响应失效；不在这里写状态。
      abortTreeRequests()
      abortAuxiliaryRequests()
    }
    // 只在数据源变化时自动读取根节点；筛选项切换由事件处理器主动触发。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device?.id, device?.ads.amsNetId, device?.ads.adsPort, device?.ads.timeoutMs, device?.ads.excludeSystemVars])

  const existingSymbols = useMemo(() => {
    const set = new Set<string>()
    if (!device) return set
    for (const tag of props.catalog.tags) {
      if (tag.deviceId !== device.id) continue
      const symbol = tag.address?.ads?.symbolPath
      if (typeof symbol === 'string' && symbol.trim() !== '') set.add(normalizeAdsSymbolKey(symbol))
    }
    return set
  }, [props.catalog.tags, device?.id])

  const flatRows = useMemo(
    () => flattenAdsTree(roots, childrenByPath, expandedPaths, loadingPaths, errorByPath, truncatedPaths),
    [roots, childrenByPath, expandedPaths, loadingPaths, errorByPath, truncatedPaths],
  )
  const selectableNodes = useMemo(() => {
    const nodes = activeSearch ? roots : flatRows.map(row => row.node)
    return nodes.filter(node => !node.hasChildren && node.canBind)
  }, [activeSearch, roots, flatRows])
  const searchGroupHint = useMemo(() => activeSearch && roots.some(node => node.hasChildren)
    ? '勾选分组会选中整组可读变量，包括未匹配的变量。'
    : undefined, [activeSearch, roots])
  const virtualWindow = useMemo(
    () => computeVirtualWindow(flatRows.length, scrollTop, TREE_VIEWPORT_HEIGHT, TREE_ROW_HEIGHT, TREE_OVERSCAN),
    [flatRows.length, scrollTop],
  )
  const visibleRows = flatRows.slice(virtualWindow.startIndex, virtualWindow.endIndex)
  const selectedNodes = Array.from(selected.values())
  const applicableCount = preview ? preview.candidateTags.length : 0

  function submitSearch(): void {
    if (!device) return
    const query = searchInput.trim()
    setActiveSearch(query)
    startRootQuery(device, query, effectiveExclude, expandArrays)
  }

  function clearSearch(): void {
    setSearchInput('')
    setActiveSearch('')
    if (device) startRootQuery(device, '', effectiveExclude, expandArrays)
  }

  function refreshTree(): void {
    if (!device) return
    startRootQuery(device, activeSearch, effectiveExclude, expandArrays)
  }

  function changeExcludeSystemVars(next: boolean): void {
    if (!device) return
    if (next) {
      setSelected(prev => new Map([...prev].filter(([, item]) => !item.isSystem)))
      resetPreviewState()
    }
    setExcludeOverrides(prev => new Map(prev).set(device.id, next))
    startRootQuery(device, activeSearch, next, expandArrays)
  }

  function changeExpandArrays(next: boolean): void {
    clearSelected()
    setExpandArrays(next)
    if (device) startRootQuery(device, activeSearch, effectiveExclude, next)
  }

  function toggleSelect(node: AdsSymbolNode, checked: boolean): void {
    if (node.hasChildren || !node.canBind) return
    const key = normalizeAdsSymbolKey(node.symbolPath)
    setSelected((prev) => {
      const next = new Map(prev)
      if (checked) next.set(key, node)
      else next.delete(key)
      return next
    })
    invalidatePreview()
  }

  function removeSelected(node: AdsSymbolNode): void {
    const key = normalizeAdsSymbolKey(node.symbolPath)
    setSelected((prev) => {
      if (!prev.has(key)) return prev
      const next = new Map(prev)
      next.delete(key)
      return next
    })
    invalidatePreview()
  }

  function selectAllBindable(): void {
    setSelected((prev) => {
      const next = new Map(prev)
      for (const node of selectableNodes) next.set(normalizeAdsSymbolKey(node.symbolPath), node)
      return next
    })
    invalidatePreview()
  }

  function clearSelected(): void {
    setSelected(new Map())
    invalidatePreview()
  }

  function generatePreview(): void {
    const target = device
    if (!target || selected.size === 0) return
    const targetError = adsTargetValidationError(target)
    if (targetError) {
      resetPreviewState()
      setPreviewError(targetError)
      return
    }
    abortAuxiliaryRequests()
    const epoch = previewEpoch.current
    const controller = new AbortController()
    previewAbort.current = controller
    const baseCatalog = latest.current.catalog
    previewBaseCatalog.current = null
    setPreview(null)
    setPreviewError(null)
    setPreviewLoading(true)
    setValidateLoading(false)
    setValidateReport(null)
    setApplyError(null)
    setApplied(false)

    const body: AdsPreviewRequest = {
      deviceId: target.id,
      selectedSymbols: Array.from(selected.values(), toAdsPreviewSelectedSymbol),
      catalog: baseCatalog,
    }
    const group = defaultGroup.trim()
    if (group) body.defaultGroup = group

    let pending: Promise<AdsPreviewResponse>
    try {
      pending = latest.current.previewAdsImport(body, controller.signal)
    } catch (cause) {
      if (previewAbort.current === controller) previewAbort.current = null
      if (alive.current && previewEpoch.current === epoch) {
        setPreviewLoading(false)
        setPreviewError(formatAdsError(cause))
      }
      return
    }
    void pending.then((response) => {
      if (!alive.current || controller.signal.aborted || previewEpoch.current !== epoch) return
      previewAbort.current = null
      if (response.deviceId !== target.id || response.candidateTags.some(tag => tag.deviceId !== target.id)) {
        setPreviewLoading(false)
        setPreviewError('预览与所选数据源不一致。请重新读取变量。')
        return
      }
      previewBaseCatalog.current = baseCatalog
      setPreview(response)
      setPreviewLoading(false)
    }, (cause: unknown) => {
      if (!alive.current || controller.signal.aborted || isAbortError(cause) || previewEpoch.current !== epoch) return
      previewAbort.current = null
      setPreviewLoading(false)
      setPreviewError(formatAdsError(cause))
    })
  }

  function applyPreview(): void {
    const currentPreview = preview
    if (!currentPreview) return
    if (currentPreview.candidateTags.length === 0) {
      setApplyError(NO_IMPORTABLE_VARIABLES)
      return
    }
    const baseCatalog = latest.current.catalog
    if (previewBaseCatalog.current !== baseCatalog) {
      setApplyError('点表草稿在生成预览后已变化，请重新生成导入预览后再应用。')
      return
    }
    const candidateCatalog = mergeAdsCandidatesIntoCatalog(baseCatalog, currentPreview)
    if (props.embedded) {
      // 向导只暂存候选。最终选择是否采集后，由管理窗口校验并提交同一份配置。
      latest.current.onApply(candidateCatalog, currentPreview.summary)
      return
    }
    validateAbort.current?.abort()
    validateEpoch.current += 1
    const epoch = validateEpoch.current
    const controller = new AbortController()
    validateAbort.current = controller
    setValidateLoading(true)
    setValidateReport(null)
    setApplyError(null)
    setApplied(false)

    let pending: Promise<DiagnosticsReport>
    try {
      pending = latest.current.validate(candidateCatalog, controller.signal)
    } catch (cause) {
      if (validateAbort.current === controller) validateAbort.current = null
      if (alive.current && validateEpoch.current === epoch) {
        setValidateLoading(false)
        setApplyError('校验请求失败，请检查连接后重试。')
      }
      return
    }
    void pending.then((report) => {
      if (!alive.current || controller.signal.aborted || validateEpoch.current !== epoch) return
      validateAbort.current = null
      setValidateLoading(false)
      setValidateReport(report)
      if (report.errorCount > 0 || !report.valid) {
        setApplyError('完整校验发现阻断错误，未应用到草稿。请修正后重试。')
        return
      }
      if (latest.current.catalog !== baseCatalog) {
        setApplyError('点表草稿在校验期间已更新，请重新生成预览后再应用。')
        return
      }
      setApplied(true)
      latest.current.onApply(candidateCatalog, currentPreview.summary)
    }, (cause: unknown) => {
      if (!alive.current || controller.signal.aborted || isAbortError(cause) || validateEpoch.current !== epoch) return
      validateAbort.current = null
      setValidateLoading(false)
      setApplyError('校验请求失败，请检查连接后重试。')
    })
  }

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault?.()
      submitSearch()
    }
  }

  function renderTreeRow(row: AdsTreeFlatRow, flatIndex: number): ReactNode {
    const { node } = row
    const key = normalizeAdsSymbolKey(node.symbolPath)
    const group = node.hasChildren ? groupSelection(node, childrenByPath, truncatedPaths, selected) : null
    const checked = group ? group.checked : selected.has(key)
    const mixed = group?.mixed ?? false
    const bound = existingSymbols.has(key)
    const expandBlockedBySearch = activeSearch.trim() !== ''
    const typeText = node.canBind && node.hmiType
      ? formatAdsTypeDisplay(node.hmiType, node.rawType)
      : node.rawType
    return (
      <div
        key={key}
        className="hmi-ads-import__row"
        data-ads-row="true"
        data-symbol-path={node.symbolPath}
        data-can-bind={!node.hasChildren && node.canBind ? 'true' : 'false'}
        data-depth={row.depth}
        style={{
          top: flatIndex * TREE_ROW_HEIGHT,
          height: TREE_ROW_HEIGHT,
          paddingLeft: 8 + row.depth * 16,
        }}
      >
        {node.hasChildren ? (
          <Tooltip content={row.expanded ? '收起分组' : '展开分组'}>
            <button
              type="button"
              className="hmi-ads-import__toggle"
              aria-label={row.expanded ? `收起 ${node.symbolPath}` : `展开 ${node.symbolPath}`}
              aria-expanded={row.expanded}
              disabled={row.loading || expandBlockedBySearch || !!loadingGroup}
              onClick={() => toggleNode(node)}
            >
              {row.loading ? '…' : row.expanded ? '▾' : '▸'}
            </button>
          </Tooltip>
        ) : <span className="hmi-ads-import__toggle-spacer" aria-hidden="true" />}
        <input
          type="checkbox"
          className="hmi-ads-import__checkbox"
          aria-label={`选择 ${node.symbolPath}`}
          aria-description={node.hasChildren ? searchGroupHint : undefined}
          checked={checked}
          aria-checked={mixed ? 'mixed' : checked}
          ref={input => { if (input) input.indeterminate = mixed }}
          disabled={!!loadingGroup || (node.hasChildren ? loadingPaths.size > 0 : !node.canBind)}
          onChange={(event) => {
            if (node.hasChildren) void selectGroup(node, checked || mixed)
            else toggleSelect(node, event.target.checked)
          }}
        />
        <Tooltip content={node.symbolPath}><code className="hmi-ads-import__path">{node.symbolPath}</code></Tooltip>
        {node.name && node.name !== node.symbolPath
          ? <span className="hmi-ads-import__name">{node.name}</span>
          : null}
        {node.arrayBounds
          ? <span className="hmi-ads-import__badge" data-kind="array">{node.arrayBounds}</span>
          : null}
        <span className="hmi-ads-import__type" data-bindable={node.canBind ? 'true' : 'false'}>{typeText}</span>
        {!node.hasChildren && !node.canBind && node.rejectReason ? <span className="hmi-ads-import__badge" data-kind="reject">不可直绑</span> : null}
        {!row.error && !node.hasChildren && !node.canBind && node.rejectReason
          ? <span className="hmi-ads-import__reject" title={node.rejectReason}>{node.rejectReason}</span>
          : null}
        {bound ? <span className="hmi-ads-import__badge" data-kind="bound">已绑</span> : null}
        {!row.error && node.comment ? <span className="hmi-ads-import__comment">{node.comment}</span> : null}
        {row.childrenTruncated
          ? <span className="hmi-ads-import__badge" data-kind="warn">子节点已截断</span>
          : null}
        {row.loading ? <span className="hmi-ads-import__row-loading" role="status">加载中…</span> : null}
        {row.error ? (
          <span className="hmi-ads-import__row-error" role="alert">
            <Tooltip content={row.error}><span className="hmi-ads-import__row-error-text" tabIndex={0}>读取失败，请检查连接后重试</span></Tooltip>
            <button
              type="button"
              className="hmi-btn hmi-btn--tiny hmi-ads-import__retry"
              disabled={!!loadingGroup}
              onClick={() => loadChildren(node)}
            >
              重试
            </button>
          </span>
        ) : null}
      </div>
    )
  }

  function renderPreviewItem(item: AdsPreviewItem, index: number): ReactNode {
    const preservedFields = item.preservedFields && item.preservedFields.length > 0
      ? item.preservedFields.map((field) => PRESERVED_FIELD_LABEL[field] ?? field).join('、')
      : '中文名称、单位、报警、历史等手工属性'
    const incomingType = item.incomingHmiType ?? item.hmiType
    const dualType = incomingType ? formatAdsTypeDisplay(incomingType, item.rawType) : item.rawType
    const badgeStatus = item.status === 'create' ? 'added'
      : item.status === 'existing_preserved' ? 'modified' : 'error'
    return (
      <li
        key={`${index}:${item.symbolPath}`}
        className="hmi-ads-import__preview-item"
        data-status={item.status}
      >
        <div className="hmi-ads-import__preview-item-head">
          <span className="hmi-tag-import__status" data-status={badgeStatus}>
            {PREVIEW_STATUS_LABEL[item.status] ?? item.status}
          </span>
          <code className="hmi-ads-import__preview-path">{item.symbolPath}</code>
          {item.tagId ? <span className="hmi-muted">变量 {item.tagId}</span> : null}
          <span
            className="hmi-ads-import__type"
            data-bindable={item.status === 'type_conflict' || item.status === 'unsupported' ? 'false' : 'true'}
          >
            {dualType}
          </span>
        </div>
        {item.status === 'existing_preserved' ? (
          <p className="hmi-ads-import__preserved">
            保留已有属性：{preservedFields}。
            {item.screenRefsCount > 0
              ? `该变量仍被 ${item.screenRefsCount} 处画面引用，请确认绑定保持有效。`
              : ''}
          </p>
        ) : null}
        {item.status === 'type_conflict' ? (
          <div className="hmi-ads-import__item-reason" data-tone="error" role="alert">
            {item.existingDataType && incomingType
              ? `已有类型 ${tagTypeLabel(item.existingDataType)} 与候选类型 ${tagTypeLabel(incomingType)} 不一致。`
              : '变量类型不一致。'}
            已保留原变量，不会自动转换。
            {item.reason && <details><summary>技术详情</summary>{item.reason}</details>}
          </div>
        ) : null}
        {item.status === 'unsupported' ? (
          <p className="hmi-ads-import__item-reason" data-tone="error" role="alert">
            {item.reason ?? '不支持该类型，请选择可读取的子变量。'}
          </p>
        ) : null}
      </li>
    )
  }

  function renderValidateReport(report: DiagnosticsReport): ReactNode {
    const passed = report.errorCount === 0 && report.valid
    return (
      <div
        className={`hmi-alert hmi-alert--inline ${passed ? '' : 'hmi-alert--error'}`}
        role={passed ? 'status' : 'alert'}
      >
        <p>
          完整校验：{report.errorCount} 个错误 · {report.warningCount} 个警告
          {passed ? ' · 通过' : ' · 未通过，已阻止应用'}
        </p>
        {report.diagnostics.length > 0 ? (
          <ul className="hmi-tag-import__list">
            {report.diagnostics.slice(0, 100).map((diagnostic, index) => (
              <li key={`${index}:${diagnostic.code}`}>
                [{diagnostic.severity === 'error' ? '错误' : '警告'}] {diagnostic.message.replaceAll('设备', '数据源')}
                <details><summary>技术详情</summary>{diagnostic.code} {diagnostic.path}</details>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    )
  }

  if (!device) {
    return (
      <section className="hmi-ads-import" aria-label={ADS_READ_LABEL}>
        <div className="hmi-alert hmi-alert--warn hmi-alert--inline hmi-ads-import__empty" role="status">
          <p>请先在「数据源」页添加倍福 ADS 数据源。</p>
        </div>
        <footer className="hmi-tag-import__foot">
          <div className="hmi-tag-import__actions">
            <button type="button" className="hmi-btn" onClick={() => latest.current.onCancel()}>取消</button>
          </div>
        </footer>
      </section>
    )
  }

  return (
    <section className="hmi-ads-import" aria-label={ADS_READ_LABEL}>
      <div className="hmi-ads-import__device-bar">
        {adsDevices.length > 1 ? (
          <label className="hmi-ads-import__device-select">
            <span className="hmi-form__label">数据源</span>
            <select className="hmi-input" aria-label="ADS 数据源" value={device.id}
              onChange={event => {
                abortTreeRequests()
                resetPreviewState()
                clearTreeState()
                setSelected(new Map())
                resetScroll()
                setDeviceId(event.target.value)
              }}>
              {adsDevices.map(item => <option key={item.id} value={item.id}>{sourceLabel(item)}</option>)}
            </select>
          </label>
        ) : <strong>数据源：{sourceLabel(device)}</strong>}
        <DataSourceStatusLight device={device} tree={meta}
          unsaved={props.embedded || props.unsavedDeviceIds?.includes(device.id)}
          reading={props.readings?.find(item => item.deviceId === device.id)} />
        {meta && meta.adsState !== 'Run' &&
          <span className="hmi-ads-import__warn">PLC 程序未运行，请联系现场人员确认。</span>}
      </div>
      <div className="hmi-ads-import__controls">
        <div className="hmi-ads-import__query">
          <input
            className="hmi-input hmi-ads-import__search"
            type="search"
            aria-label="搜索 ADS 变量"
            placeholder="按变量路径或名称搜索，如 Temp"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            onKeyDown={handleSearchKeyDown}
          />
          <button type="button" className="hmi-btn hmi-btn--tiny" onClick={submitSearch}>搜索</button>
          {searchInput || activeSearch ? (
            <button type="button" className="hmi-btn hmi-btn--tiny" onClick={clearSearch}>清空搜索</button>
          ) : null}
          <button type="button" className="hmi-btn hmi-btn--tiny" onClick={refreshTree}>
            {rootLoading ? '读取中…' : '重新读取变量'}
          </button>
        </div>
        <div className="hmi-ads-import__toggles">
          <label className="hmi-tagmanager__check">
            <input
              type="checkbox"
              aria-label="隐藏系统变量"
              checked={effectiveExclude}
              onChange={(event) => changeExcludeSystemVars(event.target.checked)}
            />
            隐藏系统变量
          </label>
          <label className="hmi-tagmanager__check">
            <input
              type="checkbox"
              aria-label="展开数组元素"
              checked={expandArrays}
              onChange={(event) => changeExpandArrays(event.target.checked)}
            />
            展开数组元素
            {selected.size > 0 && <span className="hmi-ads-import__warn">（切换会清空已选）</span>}
          </label>
        </div>
      </div>
      <div className="hmi-ads-import__layout">
        <section className="hmi-ads-import__panel hmi-ads-import__tree-panel" aria-label="PLC 变量列表">
          {loadingGroup && <div role="status" className="hmi-tagmanager__inline">
            正在读取 {loadingGroup} 下的变量…
            <button type="button" className="hmi-btn" onClick={() => {
              groupAbort.current?.abort()
              groupAbort.current = null
              setLoadingGroup(null)
            }}>停止读取</button>
          </div>}
          {groupError && <div role="alert" className="hmi-alert hmi-alert--warn">
            {groupError}
          </div>}
          {meta?.truncated ? (
            <p className="hmi-alert hmi-alert--warn hmi-alert--inline" role="status">
              仅读取了部分变量。全选只会添加当前列表中的可读变量。请缩小搜索范围或展开分组。
            </p>
          ) : null}
          <div className="hmi-ads-import__tree-toolbar">
            <span className="hmi-section-title">
              PLC 变量<SectionHint label="PLC 变量" content="勾选分组可选中组内所有可读变量。TwinCAT 内部使用的系统变量通常无需选择。" />
            </span>
            <button
              type="button"
              className="hmi-btn hmi-btn--tiny"
              disabled={!!loadingGroup || selectableNodes.length === 0}
              onClick={selectAllBindable}
            >
              {activeSearch ? '全选搜索结果' : '全选可见变量'}
            </button>
            <button
              type="button"
              className="hmi-btn hmi-btn--tiny"
              disabled={!!loadingGroup || selected.size === 0}
              onClick={clearSelected}
            >
              清空已选
            </button>
            <span className="hmi-muted tabular-nums" role="status">已选 {selected.size} 个变量</span>
          </div>
          {searchGroupHint && <span className="hmi-muted">{searchGroupHint}</span>}
          <div
            ref={treeScrollRef}
            className="hmi-ads-import__tree-scroll"
            data-ads-tree-scroll="true"
            style={{ height: TREE_VIEWPORT_HEIGHT }}
            onScroll={(event) => {
              const target = event.currentTarget ?? (event.target as { scrollTop?: number } | null)
              setScrollTop(target?.scrollTop ?? 0)
            }}
          >
            {rootError ? (
              <div className="hmi-alert hmi-alert--error hmi-alert--inline hmi-ads-import__error" role="alert">
                <SourceError detail={rootError} />
                <button type="button" className="hmi-btn hmi-btn--tiny" onClick={refreshTree}>重试</button>
              </div>
            ) : flatRows.length === 0 ? (
              <p className="hmi-muted hmi-ads-import__tree-empty" role="status">
                {rootLoading ? '正在从PLC读取变量…'
                  : activeSearch ? `没有匹配「${activeSearch}」的变量。请更换关键词或清空搜索。`
                  : meta ? '没有可显示的变量。请检查筛选条件和 PLC 变量是否已发布。'
                  : '尚未加载在线变量，请点击「重新读取变量」。'}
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

        <section className="hmi-ads-import__panel hmi-ads-import__side" aria-label="ADS 导入预览与应用">
          <div className="hmi-ads-import__side-head">
            <h4 className="hmi-section-title">待导入变量</h4>
            <label className="hmi-form__row hmi-ads-import__group">
              <span className="hmi-form__label">默认分组</span>
              <input
                className="hmi-input"
                aria-label="默认分组"
                placeholder="可选，例如 PLC"
                value={defaultGroup}
                onChange={(event) => {
                  setDefaultGroup(event.target.value)
                  invalidatePreview()
                }}
              />
            </label>
          </div>
          {selectedNodes.length > 0 && (
            <ul className="hmi-ads-import__selected">
              {selectedNodes.map((node) => (
                <li key={normalizeAdsSymbolKey(node.symbolPath)} className="hmi-ads-import__selected-item">
                  <span className="hmi-ads-import__selected-path">
                    <code>{node.symbolPath}</code>
                    <span className="hmi-ads-import__selected-type">
                      {node.hmiType ? formatAdsTypeDisplay(node.hmiType, node.rawType) : node.rawType}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="hmi-btn hmi-btn--tiny"
                    aria-label={`移除 ${node.symbolPath}`}
                    disabled={!!loadingGroup}
                    onClick={() => removeSelected(node)}
                  >
                    移除
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="hmi-ads-import__actions">
            <button
              type="button"
              className="hmi-btn hmi-btn--primary"
              disabled={!!loadingGroup || selected.size === 0 || previewLoading}
              onClick={generatePreview}
            >
              {previewLoading ? '正在生成预览…' : '生成导入预览'}
            </button>
          </div>
          {previewError
            ? <div className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert"><SourceError detail={previewError} /></div>
            : null}
          {preview ? (
            <section className="hmi-ads-import__preview" aria-label="ADS 导入预览结果">
              <div className="hmi-ads-import__summary-cards">
                <div data-kind="create" aria-label={`新增 ${preview.summary.createCount}`}>
                  <span>新增</span>
                  <strong className="tabular-nums">{preview.summary.createCount}</strong>
                </div>
                <div data-kind="preserved" aria-label={`保留属性更新 ${preview.summary.preservedCount}`}>
                  <span>保留属性更新</span>
                  <strong className="tabular-nums">{preview.summary.preservedCount}</strong>
                </div>
                <div data-kind="conflict" aria-label={`类型冲突（已阻断） ${preview.summary.conflictCount}`}>
                  <span>类型冲突（已阻断）</span>
                  <strong className="tabular-nums">{preview.summary.conflictCount}</strong>
                </div>
                <div data-kind="unsupported" aria-label={`不支持 ${preview.summary.unsupportedCount}`}>
                  <span>不支持</span>
                  <strong className="tabular-nums">{preview.summary.unsupportedCount}</strong>
                </div>
              </div>
              <ul className="hmi-ads-import__preview-items">
                {preview.items.map((item, index) => renderPreviewItem(item, index))}
              </ul>
              {applicableCount === 0 ? (
                <p className="hmi-alert hmi-alert--warn hmi-alert--inline" role="status">
                  {NO_IMPORTABLE_VARIABLES}
                </p>
              ) : null}
              <div className="hmi-ads-import__actions">
                <button
                  type="button"
                  className="hmi-btn hmi-btn--primary"
                  disabled={validateLoading || applicableCount === 0}
                  onClick={applyPreview}
                >
                  {validateLoading ? '正在校验…' : props.embedded ? '确认选择' : '校验并应用到草稿'}
                </button>
              </div>
              {validateReport ? renderValidateReport(validateReport) : null}
              {applyError
                ? <p className="hmi-alert hmi-alert--error hmi-alert--inline" role="alert">{applyError}</p>
                : null}
              {applied && !props.embedded ? (
                <p className="hmi-alert hmi-alert--inline" role="status">
                  已应用到草稿，尚未保存。
                </p>
              ) : null}
            </section>
          ) : null}
        </section>
      </div>

      <footer className="hmi-tag-import__foot">
        <span className="hmi-muted">{props.embedded ? '确认选择后，还需保存数据源。' : '点击底部的保存按钮后，草稿才会写入工程。'}</span>
        <div className="hmi-tag-import__actions">
          <button type="button" className="hmi-btn" onClick={() => latest.current.onCancel()}>取消</button>
        </div>
      </footer>
    </section>
  )
}
