import { ScreenConflictError } from '../contracts'
import type {
  AckAllResponse, AdsPreviewRequest, AdsPreviewResponse, AdsPreviewSelectedSymbol, AdsSymbolsRequest,
  AdsSymbolsResponse, AdsTestRequest, AdsTestResponse,
  AiChatRequest, AiChatResponse, AiConfigUpdate, AiConfigView, AiConnectionResult,
  AiModelsRequest, AiModelsResponse,
  AlarmListResponse, AlarmQuery, AssetItem, AssetListResponse, AssetUploadResponse,
  AuditQuery, AuditQueryResponse, AuthMeResponse, CommandWriteRequest,
  CommandWriteResponse, CopyWorkspaceRequest, CreateScreenRequest, CreateScreenResponse, CreateUserRequest,
  CreateWorkspaceRequest, DeleteScreenResponse,
  DeviceHealthSnapshot, DeviceStatusResponse, DiagnosticsReport, DuplicateScreenPreviewResponse, DuplicateScreenRequest, DuplicateScreenResponse,
  HistoryQuery, HistoryResponse, LoginRequest,
  LoginResponse, ModbusCodegenRequest, ModbusCodegenResponse, ModbusPlanRequest, ModbusPlanResponse,
  PlcopenExportFile, PlcopenExportRequest, ProjectJson, ProjectMutationResponse, ProjectResponse, SavedTagCatalog, ScreenConflict,
  ScreenJson, ScreenVersion, SimulatorDriftResponse,
  SimulatorSetRequest, TagRefsResponse, TagRuntimeValue, TagsJson, TagsResponse, TagsVersion, UpdateUserRequest,
  TwinCatSnapshot, UserSummary, WidgetBundle, WorkspaceExportFile, WorkspaceListResponse, WorkspaceProjectSummary,
  WorkspaceVersionSummary,
} from '../contracts'
import type { ParsedTagSheet } from '../tags/import'
import { adsNetIdError } from '../tags/tagForm'
import {
  appendWorkspaceQuery, isPersonalWorkspaceScope, isPublishedWorkspaceScope,
} from './workspaceScope'

/** fetch failed before a response arrived. HTTP errors and aborted requests stay distinct. */
export class HmiReadConnectionError extends TypeError {
  constructor(cause: TypeError) {
    super('无法连接 HMI 服务。请确认服务已启动，然后重试。', { cause })
    this.name = 'HmiReadConnectionError'
  }
}

export class HmiApiError extends Error {
  constructor(readonly status: number, readonly detail: unknown) {
    super(`HMI API 请求失败（${status}）`)
    this.name = 'HmiApiError'
  }

  /** 后端结构化错误码（如 `LAST_ACTIVE_ADMIN` / `USERNAME_EXISTS` / `AUTH_REQUIRED`）。 */
  get code(): string | null {
    const detail = this.detail as { code?: unknown } | undefined
    return typeof detail?.code === 'string' ? detail.code : null
  }

  /** 后端结构化可读说明（工作区、画面及业务校验接口返回的 `message`）。 */
  get serverMessage(): string | null {
    const detail = this.detail as { message?: unknown } | undefined
    return typeof detail?.message === 'string' && detail.message.trim() ? detail.message.trim() : null
  }

  get isAuthFailure(): boolean {
    return this.status === 401 || this.status === 403
  }
}

function apiPathname(input: string): string {
  const qIdx = input.indexOf('?')
  return qIdx >= 0 ? input.slice(0, qIdx) : input
}

/** 身份、用户与工作区管理接口不附带 `?workspace`/`&version` 参数。 */
function isGlobalApiPath(input: string): boolean {
  const pathname = apiPathname(input)
  return (
    pathname === '/api/auth' || pathname.startsWith('/api/auth/') ||
    pathname === '/api/users' || pathname.startsWith('/api/users/') ||
    pathname === '/api/workspaces' || pathname.startsWith('/api/workspaces/')
  )
}

function resolveApiUrl(input: string): string {
  return isGlobalApiPath(input) ? input : appendWorkspaceQuery(input)
}

function assertNotPublished(action: string): void {
  if (isPublishedWorkspaceScope()) {
    throw new Error(`当前处于只读发布版本，禁止${action}。`)
  }
}

function assertPersonalNoRealDevice(action: string): void {
  if (isPersonalWorkspaceScope()) {
    throw new Error(`个人工程仅支持仿真数据源，禁止${action}。`)
  }
}

function assertPersonalCatalogAllowed(catalog: unknown): void {
  if (!isPersonalWorkspaceScope() || !catalog || typeof catalog !== 'object') return
  const devices = (catalog as { devices?: unknown }).devices
  // 允许保留示例工程中已禁用（enabled=false）的协议预留，仅拒绝启用的非 simulator 真实设备。
  if (Array.isArray(devices) && devices.some((d) =>
    d && typeof d === 'object' &&
    (d as { protocol?: unknown }).protocol !== 'simulator' &&
    (d as { enabled?: unknown }).enabled === true,
  )) {
    throw new Error('个人工程仅支持启用仿真数据源（simulator），禁止启用真实设备。')
  }
}

function assertPersonalNoAi(): void {
  if (isPersonalWorkspaceScope()) {
    throw new Error('个人工程不支持 AI 助手功能。')
  }
}

const unauthorizedListeners = new Set<() => void>()
let cookieVersion = 0

function requireCurrentCookie(sentWithCookieVersion: number): void {
  if (sentWithCookieVersion !== cookieVersion) {
    throw new DOMException('The request belongs to a previous login session.', 'AbortError')
  }
}

export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener)
  return () => { unauthorizedListeners.delete(listener) }
}

/**
 * 所有请求统一携带 `HttpOnly` 会话 Cookie `hmi_session`。
 *
 * 前端**绝不**把会话 Token 写进 `localStorage`：浏览器只依赖 Cookie 自动携带，
 * `credentials: 'same-origin'` 保证同源请求带上 Cookie，且跨源时不会误发。
 */
async function request(input: string, init: RequestInit = {}): Promise<Response> {
  const sentWithCookieVersion = cookieVersion
  const targetUrl = resolveApiUrl(input)
  const pathname = apiPathname(input)
  let response: Response
  try {
    response = await fetch(targetUrl, { credentials: 'same-origin', ...init })
  } catch (cause) {
    if (cause instanceof TypeError && !init.signal?.aborted && (init.method ?? 'GET') === 'GET')
      throw new HmiReadConnectionError(cause)
    throw cause
  }
  init.signal?.throwIfAborted()
  // A successful login or logout has changed the browser's session cookie.
  if (response.ok && (pathname === '/api/auth/login' || pathname === '/api/auth/logout')) cookieVersion += 1
  if (response.status === 401 && pathname !== '/api/auth/login' && pathname !== '/api/auth/me') {
    requireCurrentCookie(sentWithCookieVersion)
    unauthorizedListeners.forEach((listener) => listener())
  }
  return response
}

async function json<T>(response: Response): Promise<T> {
  if (!response.ok) {
    throw new HmiApiError(response.status, await response.json().catch(() => undefined))
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

function jsonBody(
  method: 'POST' | 'PUT' | 'PATCH',
  body: unknown,
  headers?: Record<string, string>,
): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }
}

function screenUrl(screenId: string): string {
  return `/api/screens/${encodeURIComponent(screenId)}`
}

function queryString(params: Readonly<Record<string, string | number | boolean | undefined | null>>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue
    search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}

export async function getProject(): Promise<ProjectResponse> {
  return json(await request('/api/project'))
}

export async function getWidgets(): Promise<WidgetBundle> {
  return json(await request('/api/widgets'))
}

export async function getTags(group?: string): Promise<TagsResponse> {
  const query = group === undefined ? '' : `?group=${encodeURIComponent(group)}`
  return json(await request(`/api/tags${query}`))
}

/** 点表响应缺少 `ETag`：无法安全做乐观锁保存，调用方需显式降级。 */
export class MissingTagsEtagError extends Error {
  constructor() {
    super('点表响应缺少 ETag。')
    this.name = 'MissingTagsEtagError'
  }
}

/**
 * 读取点表并保留响应头 `ETag`，供 `PUT /api/tags` 的 `If-Match` 乐观锁使用。
 *
 * 与 `getTags` 共用同一端点，只是额外暴露版本标识；`ETag` 缺失时抛
 * `MissingTagsEtagError`（而不是返回空串），避免后续保存用错误凭据覆盖磁盘。
 */
async function readTagsVersion<T>(response: Response): Promise<{ tags: T; etag: string }> {
  const tags = await json<T>(response)
  const etag = response.headers.get('ETag')
  if (!etag) throw new MissingTagsEtagError()
  return { tags, etag }
}

export async function getTagsVersion(group?: string, signal?: AbortSignal): Promise<TagsVersion> {
  const query = group === undefined ? '' : `?group=${encodeURIComponent(group)}`
  return readTagsVersion(await request(`/api/tags${query}`, { cache: 'no-cache', signal }))
}

export async function getDeviceStatus(signal: AbortSignal): Promise<DeviceStatusResponse> {
  return json(await request('/api/devices/status', { cache: 'no-store', signal }))
}

export async function getDeviceHealth(signal?: AbortSignal): Promise<DeviceHealthSnapshot> {
  return json(await request('/api/devices/health', { cache: 'no-store', signal }))
}

export async function getTagRefs(tagId: string, signal?: AbortSignal): Promise<TagRefsResponse> {
  // Browsers remove dot segments from URL paths.
  const url = tagId === '.' || tagId === '..'
    ? `/api/tags/refs${queryString({ tagId })}`
    : `/api/tags/${encodeURIComponent(tagId)}/refs`
  return json(await request(url, { signal }))
}

async function readScreenVersion(response: Response): Promise<ScreenVersion> {
  const screen = await json<ScreenJson>(response)
  const etag = response.headers.get('ETag')
  if (!etag) throw new Error('画面响应缺少 ETag。')
  return { screen, etag }
}

export async function getScreen(screenId: string): Promise<ScreenVersion> {
  return readScreenVersion(await request(screenUrl(screenId), { cache: 'no-cache' }))
}

export async function saveScreen(
  screen: ScreenJson,
  etag: string,
  options: { force?: boolean; expectedRevision?: number; action?: string } = {},
): Promise<ScreenVersion> {
  assertNotPublished('保存画面')
  const { force = false, expectedRevision = screen.revision, action } = options
  const headers: Record<string, string> = { 'If-Match': etag }
  if (action) headers['X-Hmi-Action'] = action
  const response = await request(
    `${screenUrl(screen.id)}${force ? '?force=true' : ''}`,
    jsonBody('PUT', { ...screen, revision: expectedRevision }, headers),
  )
  if (response.status === 409) {
    const conflict: ScreenConflict = await response.json()
    throw new ScreenConflictError(conflict)
  }
  return readScreenVersion(response)
}

export async function getDiagnostics(): Promise<DiagnosticsReport> {
  return json(await request('/api/diagnostics'))
}

export async function writeCommand(request_: CommandWriteRequest): Promise<CommandWriteResponse> {
  assertNotPublished('下发控制指令')
  const response = await request('/api/commands/write', jsonBody('POST', request_))
  if (response.ok) return json(response)
  const detail = await response.json().catch(() => undefined)
  if (detail?.ok === false && (detail.requestId === undefined || typeof detail.requestId === 'string')) {
    switch (detail.result) {
      case 'blocked_interlock':
      case 'rejected_validation':
      case 'rejected_stale_binding':
      case 'driver_error':
      case 'audit_error':
      case 'rejected_auth':
        return detail
    }
  }
  throw new HmiApiError(response.status, detail)
}

export async function setSimulatorTag(request_: SimulatorSetRequest): Promise<TagRuntimeValue> {
  assertNotPublished('修改仿真变量')
  const result = await json<{ value: TagRuntimeValue }>(
    await request('/api/simulator/set', jsonBody('POST', request_)),
  )
  return result.value
}

/** 读取当前仿真微波动开关状态（`dev` + `simulator` + `engineer/admin`）。 */
export async function getSimulatorDrift(): Promise<SimulatorDriftResponse> {
  return json(await request('/api/simulator/drift'))
}

/** 演示遥测微波动开关（`dev` + `simulator` + `engineer/admin`）。 */
export async function setSimulatorDrift(enabled: boolean): Promise<SimulatorDriftResponse> {
  assertNotPublished('切换仿真微波动')
  return json(await request('/api/simulator/drift', jsonBody('POST', { enabled })))
}

/* ---------- 认证与用户管理 ---------- */

export async function login(request_: LoginRequest): Promise<LoginResponse> {
  return json(await request('/api/auth/login', jsonBody('POST', request_)))
}

export async function logout(): Promise<void> {
  await json(await request('/api/auth/logout', { method: 'POST' }))
}

export async function getMe(): Promise<AuthMeResponse> {
  return json(await request('/api/auth/me'))
}

export async function listUsers(): Promise<UserSummary[]> {
  return json(await request('/api/users'))
}

export async function createUser(request_: CreateUserRequest): Promise<UserSummary> {
  return json(await request('/api/users', jsonBody('POST', request_)))
}

export async function updateUser(id: number, patch: UpdateUserRequest): Promise<UserSummary> {
  return json(await request(`/api/users/${encodeURIComponent(String(id))}`, jsonBody('PATCH', patch)))
}

/* ---------- 历史趋势 ---------- */

export async function getTrendAnalysis(ids: readonly string[], fromMs: number, toMs: number, signal: AbortSignal) {
  const params = new URLSearchParams({ from: String(fromMs), to: String(toMs) })
  for (const id of ids) params.append('tagId', id)
  return json<{ tagsEtag: string; series: HistoryResponse[] }>(
    await request(`/api/trend-analysis?${params}`, { signal, cache: 'no-store' }))
}

/**
 * 统一走查询参数 `tagId` 入口，兼容 `.` / `..` 等任意合法点位 ID
 * （路径式入口会被 URL 规范化吃掉点段）。
 */
export async function getHistory(query: HistoryQuery): Promise<HistoryResponse> {
  return json(await request(`/api/history${queryString({
    tagId: query.tagId,
    from: query.fromMs,
    to: query.toMs,
    maxPoints: query.maxPoints,
  })}`))
}

/* ---------- 审计 ---------- */

export async function queryAudit(query: AuditQuery = {}): Promise<AuditQueryResponse> {
  return json(await request(`/api/audit${queryString({
    from: query.fromMs,
    to: query.toMs,
    actor: query.actor,
    tagId: query.tagId,
    action: query.action,
    result: query.result,
    limit: query.limit,
    offset: query.offset,
  })}`))
}

/* ---------- 报警 ---------- */

export async function listAlarms(query: AlarmQuery = {}): Promise<AlarmListResponse> {
  const groupFilter = query.groupFilter?.trim()
  const priority = query.priority === 'all' ? undefined : query.priority
  return json(await request(`/api/alarms${queryString({
    scope: query.scope,
    id: query.id,
    state: query.state,
    from: query.fromMs,
    to: query.toMs,
    priority,
    tagId: query.tagId,
    groupFilter: groupFilter ? groupFilter : undefined,
    limit: query.limit,
  })}`))
}

export async function ackAlarm(id: number): Promise<{ alarm: import('../contracts').AlarmEvent }> {
  assertNotPublished('确认报警')
  return json(await request(`/api/alarms/${encodeURIComponent(String(id))}/ack`, { method: 'POST' }))
}

export async function ackAllAlarms(): Promise<AckAllResponse> {
  assertNotPublished('批量确认报警')
  return json(await request('/api/alarms/ack-all', { method: 'POST' }))
}

export async function ackSelectedAlarms(ids: readonly number[]): Promise<AckAllResponse> {
  assertNotPublished('批量确认报警')
  return json(await request('/api/alarms/ack-selected', jsonBody('POST', { ids })))
}

/* ---------- 点表 ---------- */

export async function parseTagFile(
  file: File, sheetIndex: number, encoding: 'auto' | 'utf-8' | 'gb18030', signal: AbortSignal,
): Promise<ParsedTagSheet> {
  const body = new FormData()
  body.set('file', file)
  body.set('sheetIndex', String(sheetIndex))
  body.set('encoding', encoding)
  return readTagFileResponse(signal, async () =>
    json(await request('/api/tags/import/parse', { method: 'POST', body, signal })))
}

// A browser login can complete while a file response body is still being read.
async function readTagFileResponse<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  const sentWithCookieVersion = cookieVersion
  signal.throwIfAborted()
  try {
    return await read()
  } finally {
    signal.throwIfAborted()
    requireCurrentCookie(sentWithCookieVersion)
  }
}

export function exportPlcopenTags(input: PlcopenExportRequest, signal: AbortSignal): Promise<PlcopenExportFile> {
  const { groupName, variables } = input
  const body: PlcopenExportRequest = {
    groupName,
    variables: variables.map(({ name, dataType, description, initialValue }) => ({
      name, dataType, description, initialValue,
    })),
  }
  return readTagFileResponse(signal, async () => {
    const response = await request('/api/tags/export/plcopen', { ...jsonBody('POST', body), signal })
    if (!response.ok) throw new HmiApiError(response.status, await response.json().catch(() => undefined))
    if (response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/xml') {
      throw new Error('HMI 服务未返回 XML 文件。')
    }
    const disposition = response.headers.get('Content-Disposition')
    const filename = disposition?.match(/(?:^|;)\s*filename\s*=\s*"?([a-z0-9_-]+\.xml)"?\s*(?:;|$)/i)?.[1]
    return { blob: await response.blob(), filename: filename ?? 'TwinCAT.xml' }
  })
}

export async function validateTagCatalog(
  catalog: TagsJson, draftScreen: ScreenJson | undefined, signal: AbortSignal,
): Promise<DiagnosticsReport> {
  assertNotPublished('校验或修改点表')
  assertPersonalCatalogAllowed(catalog)
  return json(await request('/api/tags/validate', { ...jsonBody('POST', { catalog, draftScreen }), signal }))
}

function projectAdsTestRequest(body: AdsTestRequest): AdsTestRequest {
  // 仅保留后端 AdsTestRequest 声明的 3 个字段，多余字段会被 UnmappedMemberHandling.Disallow 拒绝。
  const projected: AdsTestRequest = { amsNetId: body.amsNetId, adsPort: body.adsPort }
  if (body.timeoutMs !== undefined) projected.timeoutMs = body.timeoutMs
  return projected
}

async function readSnapshot(response: Response, origin: TwinCatSnapshot['origin']): Promise<TwinCatSnapshot> {
  const result = await json<TwinCatSnapshot>(response)
  if (result?.origin !== origin || typeof result.complete !== 'boolean' ||
      (result.plcProject != null && typeof result.plcProject !== 'string') ||
      !Array.isArray(result.warnings) || !result.warnings.every(message => typeof message === 'string') ||
      !Array.isArray(result.nodes) || result.nodes.some(entry => {
        const node = entry?.node
        return typeof node?.symbolPath !== 'string' || typeof node.name !== 'string' ||
          typeof node.rawType !== 'string' || typeof node.hasChildren !== 'boolean' ||
          typeof node.canBind !== 'boolean' || typeof node.isSystem !== 'boolean' ||
          [entry.parentPath, node.comment, node.arrayBounds, node.hmiType, node.rejectReason]
            .some(value => value != null && typeof value !== 'string')
      })) {
    throw new Error('服务返回的 TwinCAT 变量树格式或来源不符，请重新读取。')
  }
  return result
}

function relativePath(file: File): string {
  return (file.webkitRelativePath || file.name).replaceAll('\\', '/')
}

export function readTwinCatFiles(files: readonly File[], signal: AbortSignal): Promise<TwinCatSnapshot> {
  return readTagFileResponse(signal, async () => {
    // 文件夹只取源码。编译文件和 PLCopen XML 由用户单独选择，避免上传目录中的其他 XML。
    const source = files.filter(file => /\.(plcproj|tcgvl|tcpou|tcdut)$/i.test(file.name))
    const single = files.filter(file => (files.length === 1 || !file.webkitRelativePath) && /\.(tmc|tpy|xml)$/i.test(file.name))
    if (single.length && (single.length !== 1 || source.length)) {
      throw new Error('TMC、TPY 或 PLCopen XML 必须单独上传。')
    }
    const projects = source.filter(file => /\.plcproj$/i.test(file.name))
    if (projects.length > 1) throw new Error('检测到多个 PLC 工程，请只选择一个工程的源码。')
    // plcproj 只能引用其所在目录及子目录内的文件。
    const project = projects.length ? relativePath(projects[0]) : ''
    const directory = project.slice(0, project.lastIndexOf('/') + 1).toLowerCase()
    const selected = single.length ? single : source.filter(file => relativePath(file).toLowerCase().startsWith(directory))
    if (selected.length === projects.length) throw new Error('请选择一个编译文件、PLCopen XML 或包含源码的文件夹。')
    if (selected.length > 256 || selected.reduce((total, file) => total + file.size, 0) > 16 * 1024 * 1024) {
      throw new Error('每次最多上传 256 个文件，合计不能超过 16 MiB。')
    }
    const body = new FormData()
    const paths = new Set<string>()
    const encoder = new TextEncoder()
    for (const file of selected) {
      const path = relativePath(file)
      const segments = path.split('/')
      if (segments.at(-1) !== file.name || encoder.encode(path).length > 1024 ||
          segments.some(part => !part || /[. ]$|[\x00-\x1f\x7f-\x9f:*?"<>|]/.test(part)) ||
          (!/\.tmc$/i.test(file.name) && segments.some(part => part.length > 255 || part.trim() !== part || /[%$;]/.test(part)))) {
        throw new Error('请检查文件相对路径和原文件名。每个路径最多 1024 字节。')
      }
      if (paths.has(path.toLowerCase())) throw new Error('文件相对路径重复，请重新选择文件。')
      if (!file.size) throw new Error('上传的文件内容为空。')
      paths.add(path.toLowerCase())
      body.append('files', file, file.name)
      body.append('paths', path)
    }
    const origin = single.length === 0 ? 'source' : /\.tmc$/i.test(single[0].name) ? 'tmc'
      : /\.tpy$/i.test(single[0].name) ? 'tpy' : 'xml'
    return readSnapshot(await request('/api/tags/import/twincat-symbols', { method: 'POST', body, signal }), origin)
  })
}

export function readAdsSnapshot(body: AdsTestRequest, signal: AbortSignal): Promise<TwinCatSnapshot> {
  return readTagFileResponse(signal, async () => {
    assertPersonalNoRealDevice('连接在线 ADS 设备')
    const { amsNetId, adsPort, timeoutMs } = body
    const error = adsNetIdError(amsNetId)
    if (error) throw new Error(error)
    if (!Number.isInteger(adsPort) || adsPort < 1 || adsPort > 65535) {
      throw new Error('请明确指定 ADS 端口，范围为 1 到 65535。')
    }
    if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 200 || timeoutMs > 30000)) {
      throw new Error('ADS 请求超时时间须在 200 到 30000 毫秒之间。')
    }
    return readSnapshot(await request('/api/ads/snapshot', {
      ...jsonBody('POST', projectAdsTestRequest(body)), signal, cache: 'no-store',
    }), 'ads-online')
  })
}

function projectAdsSymbolsRequest(body: AdsSymbolsRequest): AdsSymbolsRequest {
  // 仅保留后端 AdsSymbolsRequest 声明的 9 个字段并省略 undefined，防止透传展示字段触发 400。
  const projected: AdsSymbolsRequest = { amsNetId: body.amsNetId, adsPort: body.adsPort }
  if (body.timeoutMs !== undefined) projected.timeoutMs = body.timeoutMs
  if (body.parentPath !== undefined) projected.parentPath = body.parentPath
  if (body.search !== undefined) projected.search = body.search
  if (body.excludeSystemVars !== undefined) projected.excludeSystemVars = body.excludeSystemVars
  if (body.maxNodes !== undefined) projected.maxNodes = body.maxNodes
  if (body.expandArrays !== undefined) projected.expandArrays = body.expandArrays
  if (body.maxArrayExpand !== undefined) projected.maxArrayExpand = body.maxArrayExpand
  return projected
}

/**
 * 只读测试 ADS 目标连通性。后端强制白名单 `HMI_ADS_TARGETS`、工程师/管理员角色与 `dev` 模式。
 */
export async function testAdsConnection(body: AdsTestRequest, signal: AbortSignal): Promise<AdsTestResponse> {
  assertPersonalNoRealDevice('测试真实 ADS 设备连通性')
  return json(await request('/api/ads/test', { ...jsonBody('POST', projectAdsTestRequest(body)), signal }))
}

/**
 * 读取或按 `parentPath` 增量展开在线 ADS 变量树；请求体字段严格投影为 `AdsSymbolsRequest`。
 */
export async function fetchAdsSymbols(body: AdsSymbolsRequest, signal: AbortSignal): Promise<AdsSymbolsResponse> {
  assertPersonalNoRealDevice('读取真实 ADS 变量树')
  return json(await request('/api/ads/symbols', { ...jsonBody('POST', projectAdsSymbolsRequest(body)), signal }))
}

function projectAdsPreviewSymbol(item: AdsPreviewSelectedSymbol): AdsPreviewSelectedSymbol {
  // 逐字段投影，绝不透传 AdsSymbolNode 的 hmiType / canBind / hasChildren 等展示字段：
  // 后端启用了 UnmappedMemberHandling.Disallow，任何多余属性都会触发 400。
  const projected: AdsPreviewSelectedSymbol = {
    symbolPath: item.symbolPath,
    rawType: item.rawType,
  }
  if (item.name !== undefined) projected.name = item.name
  if (item.comment !== undefined) projected.comment = item.comment
  if (item.stringLength !== undefined) projected.stringLength = item.stringLength
  if (item.sourceIndexGroup !== undefined) projected.sourceIndexGroup = item.sourceIndexGroup
  if (item.sourceIndexOffset !== undefined) projected.sourceIndexOffset = item.sourceIndexOffset
  return projected
}

function projectAdsPreviewRequest(body: AdsPreviewRequest): AdsPreviewRequest {
  const projected: AdsPreviewRequest = {
    deviceId: body.deviceId,
    selectedSymbols: body.selectedSymbols.map(projectAdsPreviewSymbol),
  }
  if (body.defaultGroup !== undefined) projected.defaultGroup = body.defaultGroup
  if (body.catalog !== undefined) projected.catalog = body.catalog
  return projected
}

/**
 * ADS 符号导入预览（不保存配置）。发送前显式剔除未定义的字段，并仅保留后端允许的 7 个符号属性。
 */
export async function previewAdsImport(body: AdsPreviewRequest, signal: AbortSignal): Promise<AdsPreviewResponse> {
  assertPersonalNoRealDevice('导入真实 ADS 设备变量')
  return json(await request('/api/tags/import/ads-preview', { ...jsonBody('POST', projectAdsPreviewRequest(body)), signal }))
}

/* ---------- Phase 10 · Modbus 自动地址规划与 TwinCAT GVL/ST 代码生成 ---------- */

/** 自动无冲突地址规划（仅返回预览，不落盘；应用草稿由前端确认后执行）。 */
export async function planModbusAddresses(
  body: ModbusPlanRequest,
  signal?: AbortSignal,
): Promise<ModbusPlanResponse> {
  assertPersonalNoRealDevice('规划真实 Modbus 设备地址')
  return json(await request('/api/modbus/plan', { ...jsonBody('POST', body), signal }))
}

/** 根据选定设备点表生成 TwinCAT 3 GVL / POU / ST 映射代码（无磁盘写入）。 */
export async function generateModbusTwinCatCode(
  body: ModbusCodegenRequest,
  signal?: AbortSignal,
): Promise<ModbusCodegenResponse> {
  assertPersonalNoRealDevice('生成真实 Modbus 映射代码')
  return json(await request('/api/modbus/codegen', { ...jsonBody('POST', body), signal }))
}

/**
 * `PUT /api/tags`：带 `If-Match` 乐观锁与 `.bak` 安全落盘。
 * 冲突以 `HmiApiError(409)` + `REVISION_CONFLICT` 结构化返回，由调用方决定是否重载。
 */
function putTags(tags: unknown, etag: string, action?: string, signal?: AbortSignal): Promise<Response> {
  assertNotPublished('保存点表')
  assertPersonalCatalogAllowed(tags)
  const headers: Record<string, string> = { 'If-Match': etag }
  if (action) headers['X-Hmi-Action'] = action
  return request('/api/tags', { ...jsonBody('PUT', tags, headers), signal })
}

export async function saveTags(tags: unknown, etag: string, action?: string, signal?: AbortSignal): Promise<void> {
  const response = await putTags(tags, etag, action, signal)
  if (!response.ok) await json(response)
}

export async function saveTagCatalog(catalog: TagsJson, etag: string, signal: AbortSignal): Promise<SavedTagCatalog> {
  const { schemaVersion, devices, tags } = catalog
  return readTagsVersion(await putTags({ schemaVersion, devices, tags }, etag, undefined, signal))
}

export function getAssetUrl(path: string): string {
  const segments = path.replace(/^assets\//, '').split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.includes('\\'))) {
    throw new TypeError('设备图路径须相对于工程 assets 目录。')
  }
  return appendWorkspaceQuery(`/api/assets/${segments.map(encodeURIComponent).join('/')}`)
}

function normalizeAssetItem(item: AssetItem): AssetItem {
  const url = item.url && item.url.startsWith('/api/assets/')
    ? appendWorkspaceQuery(item.url)
    : item.path ? getAssetUrl(item.path) : item.url
  return url === item.url ? item : { ...item, url }
}

/* ---------- Phase 2B · AI 助手（`dev` + `engineer/admin`，`production` 一律 403） ---------- */

/** 读取脱敏后的模型配置；明文 `apiKey` 永不回传浏览器。 */
export async function getAiConfig(signal?: AbortSignal): Promise<AiConfigView> {
  assertPersonalNoAi()
  return json(await request('/api/ai/config', { signal }))
}

/** 保存模型配置；留空 `apiKey` 由后端保留原密钥，`clearApiKey` 显式清除。 */
export async function saveAiConfig(update: AiConfigUpdate, signal?: AbortSignal): Promise<AiConfigView> {
  assertPersonalNoAi()
  return json(await request('/api/ai/config', { ...jsonBody('PUT', update), signal }))
}

/**
 * 列出兼容接口可用的模型。
 *
 * 查询按需发起且**不写配置**：留空 `apiKey` 时后端对同一端点复用已保存密钥。
 * 前端不接触服务商原始响应，失败统一由结构化状态码映射为中文提示。
 */
export async function listAiModels(request_: AiModelsRequest, signal?: AbortSignal): Promise<AiModelsResponse> {
  assertPersonalNoAi()
  return json(await request('/api/ai/models', { ...jsonBody('POST', request_), signal }))
}

/**
 * 连通性测试。
 *
 * 传 `update` 时以后端合并「已存配置 + 本次输入」的临时结果发起测试，**不落盘**；
 * 不传时用已保存配置。后端保证只返回状态与延迟，绝不回显密钥。
 */
export async function testAiConnection(update?: AiConfigUpdate, signal?: AbortSignal): Promise<AiConnectionResult> {
  assertPersonalNoAi()
  return json(await request('/api/ai/test', update === undefined
    ? { method: 'POST', signal }
    : { ...jsonBody('POST', update), signal }))
}

/**
 * 发起一轮受控 Tool Calling 对话。
 *
 * `signal` 用于用户点「取消」或权限收紧时中止在途请求：`fetch` 会抛出
 * `AbortError`，调用方据此静默收尾而不是当作接口失败提示。
 */
export async function chatWithAi(request_: AiChatRequest, signal?: AbortSignal): Promise<AiChatResponse> {
  assertPersonalNoAi()
  return json(await request('/api/ai/chat', { ...jsonBody('POST', request_), ...(signal ? { signal } : {}) }))
}

/* ---------- Phase 12 · 工程、画面与图片素材管理 ---------- */

export async function saveProject(
  project: ProjectJson,
  etag: string,
  signal?: AbortSignal,
  expectedTagsEtag?: string,
): Promise<ProjectMutationResponse> {
  assertNotPublished('保存工程配置')
  if (isPersonalWorkspaceScope() && project.dataSourceMode !== 'simulator') {
    throw new Error('个人工程仅支持仿真数据源，不能切换为真实设备模式。')
  }
  return json(await request('/api/project', {
    ...jsonBody('PUT', project, {
      'If-Match': etag,
      ...(expectedTagsEtag ? { 'X-Hmi-Tags-Etag': expectedTagsEtag } : {}),
    }),
    signal,
  }))
}

export async function createScreen(
  body: CreateScreenRequest,
  etag: string,
  signal?: AbortSignal,
): Promise<CreateScreenResponse> {
  assertNotPublished('新建画面')
  return json(await request('/api/screens', {
    ...jsonBody('POST', body, { 'If-Match': etag }),
    signal,
  }))
}

export async function previewDuplicateScreen(
  sourceId: string,
  body: DuplicateScreenRequest,
  signal?: AbortSignal,
): Promise<DuplicateScreenPreviewResponse> {
  assertNotPublished('预览复制画面')
  const payload: DuplicateScreenRequest = {
    ...body,
    prefixReplace: body.prefixReplace
      ? { includeLabels: true, ...body.prefixReplace, dryRun: true }
      : { from: '', to: '', includeLabels: true, dryRun: true },
  }
  return json(await request(`${screenUrl(sourceId)}/duplicate`, {
    ...jsonBody('POST', payload),
    signal,
  }))
}

export async function duplicateScreen(
  sourceId: string,
  body: DuplicateScreenRequest,
  etag: string,
  signal?: AbortSignal,
): Promise<DuplicateScreenResponse> {
  assertNotPublished('复制画面')
  const payload: DuplicateScreenRequest = {
    ...body,
    prefixReplace: body.prefixReplace
      ? { includeLabels: true, ...body.prefixReplace, dryRun: false }
      : undefined,
  }
  return json(await request(`${screenUrl(sourceId)}/duplicate`, {
    ...jsonBody('POST', payload, { 'If-Match': etag }),
    signal,
  }))
}

export async function deleteScreen(
  screenId: string,
  etag: string,
  options: { force?: boolean; signal?: AbortSignal } = {},
): Promise<DeleteScreenResponse> {
  assertNotPublished('删除画面')
  const { force = false, signal } = options
  return json(await request(`${screenUrl(screenId)}${force ? '?force=true' : ''}`, {
    method: 'DELETE',
    headers: { 'If-Match': etag },
    signal,
  }))
}

export async function listAssets(signal?: AbortSignal): Promise<AssetListResponse> {
  const result = await json<AssetListResponse>(await request('/api/assets', { cache: 'no-cache', signal }))
  return { items: result.items.map(normalizeAssetItem) }
}

export async function uploadAsset(
  file: File,
  options: { folder?: string; overwrite?: boolean; signal?: AbortSignal } = {},
): Promise<AssetUploadResponse> {
  assertNotPublished('上传素材')
  const form = new FormData()
  form.append('file', file, file.name)
  if (options.folder) form.append('folder', options.folder)
  if (options.overwrite) form.append('overwrite', 'true')
  const result = await json<AssetUploadResponse>(await request('/api/assets/upload', {
    method: 'POST',
    body: form,
    signal: options.signal,
  }))
  return { item: normalizeAssetItem(result.item) }
}

export async function deleteAsset(
  relativePath: string,
  options: { force?: boolean; signal?: AbortSignal } = {},
): Promise<{ deletedPath: string }> {
  assertNotPublished('删除素材')
  const segments = relativePath.replace(/^assets\//, '').split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.includes('\\'))) {
    throw new TypeError('素材路径不合法。')
  }
  const url = `/api/assets/${segments.map(encodeURIComponent).join('/')}${options.force ? '?force=true' : ''}`
  return json(await request(url, { method: 'DELETE', signal: options.signal }))
}

/* ---------- Phase 12.1 · 个人工程与发布版本管理（全局接口，不附带 workspace 参数） ---------- */

function parseDownloadFilename(disposition: string | null, fallback: string): string {
  if (!disposition) return fallback
  const utf8 = disposition.match(/(?:^|;)\s*filename\*\s*=\s*UTF-8''([^;\r\n]+)/i)?.[1]
  if (utf8) {
    try {
      const decoded = decodeURIComponent(utf8.trim().replace(/^"|"$/g, ''))
      if (decoded) return decoded
    } catch { /* fall back to filename= */ }
  }
  const plain = disposition.match(/(?:^|;)\s*filename\s*=\s*"?([^";\r\n]+)"?\s*(?:;|$)/i)?.[1]?.trim()
  return plain || fallback
}

export async function listWorkspaces(signal?: AbortSignal): Promise<WorkspaceListResponse> {
  return json(await request('/api/workspaces', { cache: 'no-cache', signal }))
}

export async function createWorkspace(
  body: CreateWorkspaceRequest,
  signal?: AbortSignal,
): Promise<WorkspaceProjectSummary> {
  return json(await request('/api/workspaces', { ...jsonBody('POST', body), signal }))
}

export async function publishWorkspace(
  workspaceId: string,
  signal?: AbortSignal,
): Promise<WorkspaceVersionSummary> {
  return json(await request(`/api/workspaces/${encodeURIComponent(workspaceId)}/publish`, {
    method: 'POST',
    signal,
  }))
}

export async function copyWorkspace(
  workspaceId: string,
  body: CopyWorkspaceRequest,
  signal?: AbortSignal,
): Promise<WorkspaceProjectSummary> {
  const payload: CopyWorkspaceRequest = body.version?.trim()
    ? { name: body.name, version: body.version.trim() }
    : { name: body.name }
  return json(await request(`/api/workspaces/${encodeURIComponent(workspaceId)}/copy`, {
    ...jsonBody('POST', payload),
    signal,
  }))
}

export async function exportWorkspace(
  workspaceId: string,
  options: { version?: string; signal?: AbortSignal } = {},
): Promise<WorkspaceExportFile> {
  const version = options.version?.trim()
  const url = `/api/workspaces/${encodeURIComponent(workspaceId)}/export${version ? queryString({ version }) : ''}`
  const response = await request(url, { cache: 'no-store', signal: options.signal })
  if (!response.ok) {
    throw new HmiApiError(response.status, await response.json().catch(() => undefined))
  }
  const fallback = `workspace-${workspaceId.slice(0, 8)}${version ? `-${version.slice(0, 8)}` : ''}.zip`
  return {
    blob: await response.blob(),
    filename: parseDownloadFilename(response.headers.get('Content-Disposition'), fallback),
  }
}

export async function importWorkspace(
  file: File,
  options: { name?: string; signal?: AbortSignal } = {},
): Promise<WorkspaceProjectSummary> {
  const form = new FormData()
  form.append('file', file, file.name)
  if (options.name?.trim()) form.append('name', options.name.trim())
  return json(await request('/api/workspaces/import', {
    method: 'POST',
    body: form,
    signal: options.signal,
  }))
}

export const apiClient = {
  getProject, saveProject, createScreen, previewDuplicateScreen, duplicateScreen, deleteScreen,
  listAssets, uploadAsset, deleteAsset,
  listWorkspaces, createWorkspace, publishWorkspace, copyWorkspace, exportWorkspace, importWorkspace,
  getWidgets, getTags, getTagsVersion, getDeviceStatus, getDeviceHealth, getTagRefs, getScreen, saveScreen, getDiagnostics,
  writeCommand, setSimulatorTag, getSimulatorDrift, setSimulatorDrift, getAssetUrl,
  login, logout, getMe, onUnauthorized, listUsers, createUser, updateUser,
  getHistory, getTrendAnalysis, queryAudit, listAlarms, ackAlarm, ackAllAlarms, ackSelectedAlarms, saveTags, saveTagCatalog, parseTagFile, exportPlcopenTags,
  validateTagCatalog, testAdsConnection, fetchAdsSymbols, previewAdsImport, readTwinCatFiles, readAdsSnapshot,
  planModbusAddresses, generateModbusTwinCatCode,
  getAiConfig, saveAiConfig, listAiModels, testAiConnection, chatWithAi,
}
