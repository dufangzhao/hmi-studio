import type { ProjectJson } from './project'
import type { ScreenJson, TopologyState } from './screen'
import type { TagQuality, TagRuntimeValue, TagsJson, TagValue } from './tags'
import type { WidgetManifest } from './widget'

export interface ProjectResponse {
  project: ProjectJson
  mode: 'dev' | 'production'
  themes: string[]
  projectDirName: string
}

export interface WidgetBundle {
  schemaVersion: '1.0'
  widgets: WidgetManifest[]
}

export interface TagsResponse extends Pick<TagsJson, 'devices' | 'tags'> {
  values: Record<string, TagRuntimeValue>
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
}

export type CommandWriteResponse = (
  | { ok: true; result: 'ok'; requestId: string }
  | {
      ok: false
      result: 'blocked_interlock' | 'rejected_validation' | 'rejected_stale_binding' | 'driver_error' | 'audit_error'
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
  tag_snapshot: { values: Record<string, TagRuntimeValue> }
  tag_delta: { changes: TagRuntimeValue[] }
  topology_state: TopologyState
  project_reloaded: ProjectReloaded
  project_reload_error: { file: string; message: string; diagnostics: DiagnosticItem[] }
}

export type WsServerFrame = {
  [Type in keyof WsPayloads]: { type: Type; tsMs: number; payload: WsPayloads[Type] }
}[keyof WsPayloads]

export interface SubscribeScreenFrame {
  type: 'subscribe_screen'
  screenId: string
}
