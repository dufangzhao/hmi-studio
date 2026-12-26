import type { EquipmentUse, ProjectJson, ScreenKind } from './project'
import type { ScreenJson, TopologyState } from './screen'
import type { TagAlarm, TagQuality, TagRuntimeValue, TagsJson, TagValue } from './tags'
import type { WidgetManifest } from './widget'

/* ---------- Phase 2A · 认证与 RBAC ---------- */

export type HmiRole = 'viewer' | 'operator' | 'engineer' | 'admin'

/** 角色等级：与后端 `HmiRoles.Rank` 严格一致，禁止本地自行发明权限。 */
export const ROLE_RANK: Readonly<Record<HmiRole, number>> = {
  viewer: 1, operator: 2, engineer: 3, admin: 4,
}

export function roleAllows(role: HmiRole | null | undefined, minimum: HmiRole): boolean {
  return role !== null && role !== undefined && ROLE_RANK[role] >= ROLE_RANK[minimum]
}

export interface AuthUser {
  id: number
  username: string
  role: HmiRole
}

export interface AuthMeResponse {
  authenticated: boolean
  user: AuthUser | null
  /** 仅 `dev` 模式出现：4 个演示角色名，供登录框一键填充。 */
  devQuickAccounts?: HmiRole[]
}

export interface LoginRequest {
  username: string
  password: string
}

export interface LoginResponse {
  user: AuthUser
  /** 仅显式请求 `X-Hmi-Return-Token: 1` 时返回；浏览器端一律依赖 HttpOnly Cookie。 */
  token?: string | null
}

export interface UserSummary extends AuthUser {
  isActive: boolean
  createdAtMs: number
}

export interface CreateUserRequest {
  username: string
  password: string
  role: HmiRole
}

export interface UpdateUserRequest {
  role?: HmiRole
  isActive?: boolean
  password?: string
}

/* ---------- Phase 2A · 历史趋势 ---------- */

export interface HistoryPoint {
  tsMs: number
  value: unknown
  quality: TagQuality
}

export interface HistoryResponse {
  tagId: string
  name: string
  unit: string | null
  fromMs: number
  toMs: number
  alarm: TagAlarm | null
  points: HistoryPoint[]
}

export interface HistoryQuery {
  tagId: string
  fromMs: number
  toMs: number
  maxPoints?: number
}

/* ---------- Phase 2A · 审计 ---------- */

export type AuditResult = 'ok' | 'blocked_interlock' | 'rejected_auth' | 'rejected_stale_binding' |
  'rejected_validation' | 'driver_error' | 'audit_error' | 'state_unknown'

export type AuditAction =
  | 'command.write' | 'alarm.ack' | 'auth.login' | 'auth.logout'
  | 'screen.save' | 'tags.save' | 'ai.apply' | (string & {})

export interface AuditEntry {
  tsMs: number
  actor: string
  role: string
  clientIp: string
  action: AuditAction
  tagId: string
  requestId: string
  result: AuditResult | string
  oldValue: unknown
  newValue: unknown
  interlockValue?: unknown
  screenId?: string | null
  nodeId?: string | null
  reason?: string | null
  code?: string | null
  interlockTag?: string | null
  interlockQuality?: string | null
}

export interface AuditQuery {
  fromMs?: number
  toMs?: number
  actor?: string
  tagId?: string
  action?: string
  result?: string
  limit?: number
  offset?: number
}

export interface AuditQueryResponse {
  items: AuditEntry[]
  total: number
}

/* ---------- Phase 2A · 报警 ---------- */

export type AlarmPriority = 'low' | 'medium' | 'high' | 'critical'
export type AlarmState = 'active_unack' | 'active_ack' | 'returned_unack' | 'cleared'
export type AlarmEventKind = 'raised' | 'updated' | 'cleared'
export type AlarmScope = 'active' | 'history'

export interface AlarmEvent {
  id: number
  tagId: string
  ruleType: string
  priority: AlarmPriority
  state: AlarmState
  raisedAtMs: number
  triggerValue: unknown
  message: string | null
  threshold?: number | null
  ackedAtMs?: number | null
  ackedBy?: string | null
  returnedAtMs?: number | null
}

export interface AlarmSnapshotPayload {
  alarms: AlarmEvent[]
}

export interface AlarmEventPayload {
  event: AlarmEventKind
  alarm: AlarmEvent
}

export interface AlarmQuery {
  scope?: AlarmScope
  id?: number
  state?: AlarmState
  fromMs?: number
  toMs?: number
  priority?: AlarmPriority | 'all'
  tagId?: string
  groupFilter?: string
  limit?: number
}

export interface AlarmListResponse {
  alarms: AlarmEvent[]
}

export interface AckAllResponse {
  count: number
  alarms: AlarmEvent[]
}

/** 未确认（`active_unack` / `returned_unack`）才计入徽标与横幅。 */
export function isAlarmUnacknowledged(alarm: AlarmEvent): boolean {
  return alarm.state === 'active_unack' || alarm.state === 'returned_unack'
}

/** `critical` / `high` 视为高优先级：触发横幅与告警音。 */
export function isAlarmHighPriority(alarm: AlarmEvent): boolean {
  return alarm.priority === 'critical' || alarm.priority === 'high'
}

/* ---------- Phase 2A · 模拟器微波动 ---------- */

export interface SimulatorDriftResponse {
  enabled: boolean
  eligibleCount?: number
}

/* ---------- Phase 2B · AI 助手（严格对齐 Hmi.Ai 契约） ---------- */

/**
 * `PUT /api/ai/config` 请求体。
 *
 * 留空 `apiKey` 时后端保留原密钥；`baseUrl` 指向不同端点时**不会**复用旧密钥
 * （防止旧密钥被发往第三方主机），因此改 `baseUrl` 必须同时提供新 `apiKey`。
 */
export interface AiConfigUpdate {
  baseUrl?: string
  apiKey?: string
  model?: string
  temperature?: number
  maxToolSteps?: number
  timeoutSec?: number
  clearApiKey?: boolean
}

/** `GET/PUT /api/ai/config` 脱敏视图：明文密钥永不离开服务端。 */
export interface AiConfigView {
  configured: boolean
  baseUrl: string | null
  model: string | null
  temperature: number
  maxToolSteps: number
  timeoutSec: number
  hasApiKey: boolean
  apiKeyMasked: string | null
}

/**
 * `POST /api/ai/models` 请求体：只用于发现模型，不落盘。
 *
 * `apiKey` 留空时后端在**同一端点**自动复用已保存密钥；`clearApiKey` 表示用户
 * 已在本次表单中请求移除旧密钥。前端绝不回传掩码值。
 */
export interface AiModelsRequest {
  baseUrl: string
  apiKey?: string
  clearApiKey?: boolean
  timeoutSec?: number
}

/** `POST /api/ai/models` 成功响应。 */
export interface AiModelsResponse {
  models: string[]
}

/** `POST /api/ai/test` 连通性结果。 */
export interface AiConnectionResult {
  ok: boolean
  statusCode: number | null
  latencyMs: number
  model: string | null
  message: string
}

export interface AiChatMessage {
  role: 'user' | 'assistant'
  content: string
}

/**
 * `POST /api/ai/chat` 的附件项。
 *
 * `dataBase64` 是**不含 data URL 前缀**的标准 Base64；附件只随本轮最后一条用户
 * 消息提交，历史轮次只保留文件名，不重复上传二进制。
 */
export interface AiChatAttachment {
  name: string
  mediaType: string
  dataBase64: string
}

/**
 * `POST /api/ai/chat` 请求体。`currentDraftScreen` 仅编辑态携带，避免运行态把脏草稿发上云。
 *
 * `model` 是当前对话的临时模型选择：未选择时省略，沿用已保存的默认模型；
 * `attachments` 只属于本轮用户消息，纯文本消息省略。
 */
export interface AiChatRequest {
  messages: AiChatMessage[]
  screenId: string
  selectedNodeId?: string | null
  selectedNodeIds?: string[] | null
  currentDraftScreen?: ScreenJson | null
  model?: string
  attachments?: AiChatAttachment[]
}

/** 受控工具调用轨迹（后端已脱敏）。 */
export interface ToolCallTrace {
  name: string
  ok: boolean
  summary: string
}

export interface ScreenDiff {
  addedNodes: string[]
  modifiedNodes: string[]
  removedNodes: string[]
  addedEdges: string[]
  modifiedEdges: string[]
  removedEdges: string[]
}

export interface ScreenProposal {
  summary: string
  screenId: string
  baseEtag: string
  fromDraft: boolean
  valid: boolean
  diagnostics: DiagnosticItem[]
  diff: ScreenDiff
  screen: ScreenJson
}

export interface TagsDiff {
  addedTags: string[]
  modifiedTags: string[]
  removedTags: string[]
}

export interface TagsProposal {
  summary: string
  baseEtag: string
  valid: boolean
  diagnostics: DiagnosticItem[]
  diff: TagsDiff
  /** 合并后的完整点表文件（`schemaVersion` + `devices` + `tags`）。 */
  tagsCatalog: TagsJson
}

export interface AiChatResponse {
  reply: string
  toolCalls: ToolCallTrace[]
  screenProposal: ScreenProposal | null
  tagsProposal: TagsProposal | null
}

/** `GET /api/tags` 的响应体 + `ETag`，供 `PUT /api/tags` 乐观锁使用。 */
export interface TagsVersion {
  tags: TagsResponse
  etag: string
}

/** `PUT /api/tags` 返回本次保存的完整配置与版本。实时值由 WebSocket 提供。 */
export interface SavedTagCatalog {
  tags: TagsJson
  etag: string
}

/** 提案诊断中是否存在阻断性 `error`。 */
export function hasBlockingDiagnostics(diagnostics: readonly DiagnosticItem[] | undefined): boolean {
  return (diagnostics ?? []).some((diagnostic) => diagnostic.severity === 'error')
}

/** 画面提案是否可安全应用到当前画布（同屏 + `valid` + 零 `error`）。 */
export function canApplyScreenProposal(
  proposal: ScreenProposal | null | undefined,
  activeScreenId: string | null | undefined,
): boolean {
  if (!proposal || !proposal.valid || !activeScreenId) return false
  if (proposal.screenId !== activeScreenId) return false
  return !hasBlockingDiagnostics(proposal.diagnostics)
}

/** 点表提案是否可安全落盘（`valid` + 零 `error`）。 */
export function canApplyTagsProposal(proposal: TagsProposal | null | undefined): boolean {
  if (!proposal || !proposal.valid) return false
  return !hasBlockingDiagnostics(proposal.diagnostics)
}

export interface ProjectResponse {
  /** Computed from all saved screens. Never persisted in the project definition. */
  screenInterlocks?: Record<string, string[]>
  entryProtectedCommands?: string[]
  equipmentUses?: EquipmentUse[]
  project: ProjectJson
  mode: 'dev' | 'production'
  themes: string[]
  projectDirName: string
  liveControlEnabled?: boolean
  projectEtag?: string
  workspaceEnabled?: boolean
}

/* ---------- Phase 12.1 · 个人工程与只读发布版本 ---------- */

export type WorkspaceTemplate = 'blank' | 'current'

export interface WorkspaceVersionSummary {
  id: string
  createdAt: number
}

export interface WorkspaceScreenSummary {
  id: string
  title: string
  kind?: ScreenKind
}

export interface WorkspaceProjectSummary {
  id: string
  name: string
  defaultScreen?: string
  screens?: WorkspaceScreenSummary[]
  versions: WorkspaceVersionSummary[]
}

export interface WorkspaceListResponse {
  projects: WorkspaceProjectSummary[]
}

export interface CreateWorkspaceRequest {
  name: string
  template: WorkspaceTemplate
  initialScreenTitle?: string
}

export interface CopyWorkspaceRequest {
  name: string
  version?: string
}

export interface WorkspaceExportFile {
  blob: Blob
  filename: string
}

/* ---------- Phase 12 · 工程、画面与素材管理 ---------- */

export interface ProjectMutationResponse {
  project: ProjectJson
  projectEtag: string
}

export interface CreateScreenRequest {
  id: string
  title: string
  kind?: 'screen' | 'popup'
  width?: number
  height?: number
  gridSize?: number
  backgroundToken?: string
  popup?: {
    width?: number
    height?: number
    closeOnBackdrop?: boolean
  }
}

export interface CreateScreenResponse extends ProjectMutationResponse {
  screen: ScreenJson
  screenEtag: string
}

export interface PrefixReplaceOptions {
  from: string
  to: string
  includeLabels?: boolean
  dryRun?: boolean
}

export interface DuplicateScreenRequest {
  newId: string
  newTitle: string
  kind?: 'screen' | 'popup'
  popup?: {
    width?: number
    height?: number
    closeOnBackdrop?: boolean
  }
  prefixReplace?: PrefixReplaceOptions
}

export interface DuplicateScreenPreviewResponse {
  dryRun: true
  remappedCount: number
  matchedTagCount: number
  missingTagIds: string[]
  previewNodeCount: number
}

export interface DuplicateScreenResponse extends ProjectMutationResponse {
  screen: ScreenJson
  screenEtag: string
  remappedCount: number
  matchedTagCount: number
  missingTagIds: string[]
}

export interface ScreenReferenceItem {
  screenId: string
  screenTitle: string
  nodeId: string
  propName: string
}

export interface DeleteScreenResponse extends ProjectMutationResponse {
  deletedId: string
}

export interface AssetItem {
  path: string
  url: string
  sizeBytes: number
  contentType: string
  modifiedMs: number
}

export interface AssetListResponse {
  items: AssetItem[]
}

export interface AssetUploadResponse {
  item: AssetItem
}

export interface AssetReferenceItem {
  screenId: string
  screenTitle: string
  nodeId: string
  propName: string
}

export interface WidgetBundle {
  schemaVersion: '1.0'
  widgets: WidgetManifest[]
}

export interface TagsResponse extends Pick<TagsJson, 'devices' | 'tags'> {
  values: Record<string, TagRuntimeValue>
  tagsEtag?: string
}

export interface TagReference {
  screenId: string
  screenTitle: string
  nodeId: string
  widgetId: string
  label: string
  slotKey: string
}

export interface TagRefsResponse {
  tagId: string
  nodeRefs: TagReference[]
  alarmConfigured: boolean
  alarmEnabled: boolean
}

export interface DiagnosticItem {
  code: string
  severity: 'error' | 'warn'
  message: string
  file: string
  path: string
  line?: number
  column?: number
}

export interface DeviceHealthEntry {
  deviceId: string
  protocol: string
  state: string
  lastSuccessMs: number | null
}

export interface DeviceHealthSnapshot {
  mode: string
  tagsEtag: string
  devices: DeviceHealthEntry[]
}

export interface DiagnosticsReport {
  diagnostics: DiagnosticItem[]
  errorCount: number
  warningCount: number
  valid: boolean
}

export interface ScreenVersion {
  screen: ScreenJson
  etag: string
}

export interface ScreenConflict {
  code: string
  currentRevision?: number | null
  currentEtag?: string | null
  message: string
  diskNodeCount?: number | null
  diskEdgeCount?: number | null
}

export class ScreenConflictError extends Error {
  readonly status = 409

  constructor(readonly conflict: ScreenConflict) {
    super(conflict.message ?? '画面文件已更新，请重新加载或确认覆盖。')
    this.name = 'ScreenConflictError'
  }

  get currentRevision() { return this.conflict.currentRevision }
  get currentEtag() { return this.conflict.currentEtag }
}

export interface CommandWriteRequest {
  tagId: string
  value: TagValue
  confirmed: boolean
  screenId?: string
  nodeId?: string
  interlockTag?: string
  reason?: string
  actor?: string
  clientCommandId?: string
  expectedTagsEtag?: string
  expectedScreenRevision?: number
  expectedDataSourceMode?: ProjectJson['dataSourceMode']
}

export type CommandWriteResponse = (
  | { ok: true; result: 'ok'; requestId: string }
  | {
      ok: false
      result: 'blocked_interlock' | 'rejected_validation' | 'rejected_stale_binding' | 'rejected_auth' |
        'driver_error' | 'audit_error' | 'state_unknown'
      requestId?: string
    }
) & {
  code?: string | null
  message?: string | null
  tagId?: string | null
  oldValue?: TagValue
  newValue?: TagValue
  quality?: TagQuality | null
  tsMs?: number | null
  interlockTag?: string | null
  interlockValue?: TagValue
  interlockQuality?: TagQuality | null
}

export interface SimulatorSetRequest {
  tagId: string
  value?: TagValue
  quality?: TagQuality
}

export type ProjectReloaded = { etag: string } & (
  | { scope: 'screen'; screenId: string; revision: number }
  | { scope: 'tags' | 'project' }
)

interface WsPayloads {
  tag_snapshot: { values: Record<string, TagRuntimeValue>; dataSourceMode?: ProjectJson['dataSourceMode'] }
  tag_delta: { changes: TagRuntimeValue[] }
  topology_state: TopologyState
  project_reloaded: ProjectReloaded
  project_reload_error: { file: string; message: string; diagnostics: DiagnosticItem[] }
  alarm_snapshot: AlarmSnapshotPayload
  alarm_event: AlarmEventPayload
}

export type WsServerFrame = {
  [Type in keyof WsPayloads]: { type: Type; tsMs: number; payload: WsPayloads[Type] }
}[keyof WsPayloads]

export interface SubscribeScreenFrame {
  type: 'subscribe_screen'
  screenId: string
  auxScreenIds?: string[]
}

export interface SubscribeAuxFrame {
  type: 'subscribe_aux'
  screenId: string
}

export interface UnsubscribeAuxFrame {
  type: 'unsubscribe_aux'
  screenId: string
}
