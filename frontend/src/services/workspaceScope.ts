export const WORKSPACE_ID_RE = /^[0-9a-f]{32}$/

export type ParsedWorkspaceLocation =
  | { kind: 'root' }
  | { kind: 'workspace'; workspaceId: string; versionId: string | null }
  | { kind: 'invalid'; reason: string }

export type WorkspaceNavigationTarget =
  | { kind: 'root'; screenId?: string | null; edit?: boolean }
  | { kind: 'workspace'; workspaceId: string; versionId?: string | null; screenId?: string | null; edit?: boolean }

export function parseWorkspaceLocation(search: string): ParsedWorkspaceLocation {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const workspaceValues = params.getAll('workspace')
  const versionValues = params.getAll('version')
  const hasWorkspace = workspaceValues.length > 0
  const hasVersion = versionValues.length > 0
  if (!hasWorkspace && !hasVersion) return { kind: 'root' }

  if (workspaceValues.length > 1) {
    return {
      kind: 'invalid',
      reason: '地址包含重复的个人工程参数（workspace），已阻止回落到默认工程。',
    }
  }
  if (versionValues.length > 1) {
    return {
      kind: 'invalid',
      reason: '地址包含重复的发布版本参数（version），已阻止回落到默认工程。',
    }
  }

  const rawWorkspace = workspaceValues[0]?.trim() ?? ''
  if (!hasWorkspace || !rawWorkspace) {
    return {
      kind: 'invalid',
      reason: '地址缺少有效的个人工程编号（workspace），已阻止回落到默认工程。',
    }
  }
  if (!WORKSPACE_ID_RE.test(rawWorkspace)) {
    return {
      kind: 'invalid',
      reason: '地址中的个人工程编号格式无效，已阻止回落到默认工程。',
    }
  }

  if (!hasVersion) {
    return { kind: 'workspace', workspaceId: rawWorkspace, versionId: null }
  }

  const rawVersion = versionValues[0]?.trim() ?? ''
  if (!rawVersion || !WORKSPACE_ID_RE.test(rawVersion)) {
    return {
      kind: 'invalid',
      reason: '地址中的发布版本编号格式无效，已阻止回落到默认工程。',
    }
  }
  return { kind: 'workspace', workspaceId: rawWorkspace, versionId: rawVersion }
}

export function readCurrentWorkspaceSearch(): string {
  if (typeof window !== 'undefined' && typeof window.location?.search === 'string') {
    return window.location.search
  }
  if (typeof location !== 'undefined' && typeof location?.search === 'string') {
    return location.search
  }
  return ''
}

export function readCurrentWorkspaceLocation(): ParsedWorkspaceLocation {
  return parseWorkspaceLocation(readCurrentWorkspaceSearch())
}

export function isPersonalWorkspaceScope(scope: ParsedWorkspaceLocation = readCurrentWorkspaceLocation()): boolean {
  return scope.kind === 'workspace'
}

export function isPublishedWorkspaceScope(scope: ParsedWorkspaceLocation = readCurrentWorkspaceLocation()): boolean {
  return scope.kind === 'workspace' && scope.versionId !== null
}

/**
 * 判断当前是否处于仓库内置的空白启动占位根工程（`projects/blank`）。
 * 仅在未打开具体个人工程且个人工作区已启用时返回 true；真实站点工程（如 `demo`、现场工程）一律返回 false。
 */
export function isBlankStarterRoot(
  project: { workspaceEnabled?: boolean; projectDirName?: string; project?: { id?: string } } | null | undefined,
  currentWorkspaceId: string | null,
): boolean {
  return Boolean(
    !currentWorkspaceId &&
    project?.workspaceEnabled === true &&
    project.projectDirName === 'blank' &&
    project.project?.id === 'blank',
  )
}

/**
 * 为工程级 HTTP、素材与 WebSocket 地址附加当前 `?workspace=<id>(&version=<id>)`。
 *
 * - 根工程下原样返回，保证零影响；
 * - URL 参数异常时显式抛错，杜绝丢参后误入根工程；
 * - 幂等处理已包含 `workspace`/`version` 查询串的地址，避免重复参数。
 */
export function appendWorkspaceQuery(
  url: string,
  scope: ParsedWorkspaceLocation = readCurrentWorkspaceLocation(),
): string {
  if (scope.kind === 'root') return url
  if (scope.kind === 'invalid') throw new Error(scope.reason)

  const hashIdx = url.indexOf('#')
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : ''
  const beforeHash = hashIdx >= 0 ? url.slice(0, hashIdx) : url
  const qIdx = beforeHash.indexOf('?')
  const base = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash
  const existingQuery = qIdx >= 0 ? beforeHash.slice(qIdx + 1) : ''

  if (!existingQuery) {
    const suffix = scope.versionId
      ? `workspace=${scope.workspaceId}&version=${scope.versionId}`
      : `workspace=${scope.workspaceId}`
    return `${base}?${suffix}${hash}`
  }

  const params = new URLSearchParams(existingQuery)
  if (!params.has('workspace') && !params.has('version')) {
    const suffix = scope.versionId
      ? `workspace=${scope.workspaceId}&version=${scope.versionId}`
      : `workspace=${scope.workspaceId}`
    return `${beforeHash}&${suffix}${hash}`
  }

  params.set('workspace', scope.workspaceId)
  if (scope.versionId) params.set('version', scope.versionId)
  else params.delete('version')
  return `${base}?${params.toString()}${hash}`
}

export function buildWorkspacePageUrl(
  target: WorkspaceNavigationTarget,
  currentLocation?: { pathname?: string; search?: string },
): string {
  const loc = currentLocation ?? (typeof window !== 'undefined' ? window.location : undefined)
  const pathname = loc?.pathname && loc.pathname.trim() ? loc.pathname : '/'
  const params = new URLSearchParams((loc?.search ?? '').replace(/^\?/, ''))
  // 切换工程或版本时移除旧工程的画面、编辑态与工作区参数，避免新工程加载旧画面 ID。
  params.delete('screen')
  params.delete('workspace')
  params.delete('version')
  params.delete('edit')
  if (target.kind === 'workspace') {
    params.set('workspace', target.workspaceId)
    if (target.versionId) params.set('version', target.versionId)
  }
  if (target.screenId && target.screenId.trim()) params.set('screen', target.screenId)
  const isPublishedTarget = target.kind === 'workspace' && Boolean(target.versionId)
  if (target.edit && !isPublishedTarget) params.set('edit', '1')
  const query = params.toString()
  return query ? `${pathname}?${query}` : pathname
}

let navigatorOverride: ((url: string) => void) | null = null

export function navigateToWorkspacePage(
  target: WorkspaceNavigationTarget,
  currentLocation?: { pathname?: string; search?: string },
): string {
  const url = buildWorkspacePageUrl(target, currentLocation)
  if (navigatorOverride) {
    navigatorOverride(url)
  } else if (typeof window !== 'undefined') {
    if (typeof window.location?.assign === 'function') {
      window.location.assign(url)
    } else if (window.location) {
      window.location.href = url
    }
  }
  return url
}

/** 仅用于单测拦截整页跳转。 */
export function setWorkspaceNavigatorForTest(fn: ((url: string) => void) | null): void {
  navigatorOverride = fn
}
